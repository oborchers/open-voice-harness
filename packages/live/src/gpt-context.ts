import { contextBridgeRatio, LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveConnect, LiveRecordingHistory } from '@ovh/core/contracts';
import {
  appendTokenCount,
  countAppendTokens,
  preloadTokenizer,
  splitForAppend,
} from './gpt-injection';
import { gptStartupInstructionBudget, assertLiveInstructionLimit } from './instruction-budget';
import { startup } from './protocol';

type Startup = ReturnType<typeof startup>;
type Message = Startup['session']['input'][number];

const omissionNotice: Message = {
  type: 'message',
  role: 'developer',
  content: [
    {
      type: 'input_text',
      text: 'Some saved context did not fit the model context window. Do not assume what was omitted.',
    },
  ],
};

function messageTokens(message: Message): number {
  return countAppendTokens(JSON.stringify(message) + ',');
}

export function assertConnectable(
  input: LiveConnect,
  { delegation, backendModel }: { delegation?: string; backendModel?: string },
  dispatcher: boolean,
): void {
  if (!input.model || (delegation !== 'client' && !backendModel))
    throw new LiveConnectionRejected('Live model and backend model are required');
  if (delegation === 'client' && !dispatcher)
    throw new LiveConnectionRejected('Client delegation requires a dispatcher and scheduler');
}

export function startupAppends(input: LiveConnect): string[] {
  return input.instructionOverflow ? splitForAppend(input.instructionOverflow, (part) => part) : [];
}

function countStartup(event: Startup) {
  const messages = event.session.input;
  event.session.input = [];
  const overhead = countAppendTokens(JSON.stringify(event));
  event.session.input = messages;
  return overhead;
}

export function gptStartupSize(input: LiveConnect, window: number) {
  preloadTokenizer();
  // The relay can trim restored context. Keep room for its omission notice.
  const used =
    countStartup(startup(input)) +
    appendTokenCount(startupAppends(input)) +
    messageTokens(omissionNotice);
  return { used, limit: contextBudget(input, window) };
}

export function startupContext(
  input: LiveConnect,
  window: number,
  overflow: readonly string[] = [],
): { event: Startup; used: number; omitted: number; admitted?: LiveRecordingHistory } {
  assertLiveInstructionLimit('gpt-live', input.instructions, gptStartupInstructionBudget);
  const limit = contextBudget(input, window) - appendTokenCount(overflow);
  const event = startup(input);
  const messages = event.session.input;
  const overhead = countStartup(event);
  const used = overhead + messages.reduce((total, message) => total + messageTokens(message), 0);
  if (used <= limit) return { event, used, omitted: 0 };

  const minimum = overhead + messageTokens(omissionNotice);
  if (minimum > limit)
    throw new LiveConnectionRejected('GPT-Live setup exceeds the model context window');
  let remaining = limit - minimum;
  const selected = new Set<Message>();
  const include = (message: Message) => {
    const size = messageTokens(message);
    if (size > remaining) return false;
    remaining -= size;
    selected.add(message);
    return true;
  };

  const briefs =
    messages.length -
    input.history.length -
    Number(!!input.history.length && !!input.historyBoundary);
  const stateAndSummary = Number(!!input.stateBrief) + Number(!!input.summaryBrief);
  const boundary = messages.at(briefs + input.history.length);
  if (boundary) include(boundary);
  for (const message of messages.slice(0, stateAndSummary)) include(message);
  let partial: { original: Message; message: Message } | undefined;
  const history = messages.slice(briefs, briefs + input.history.length);
  for (const message of history.slice().reverse()) {
    if (include(message)) continue;
    const suffix = fitSuffix(message, (candidate) => messageTokens(candidate) <= remaining);
    if (suffix) {
      remaining -= messageTokens(suffix);
      partial = { original: message, message: suffix };
    }
    break;
  }
  for (const message of messages.slice(stateAndSummary, briefs)) include(message);
  event.session.input = [
    omissionNotice,
    ...messages.flatMap((message) =>
      selected.has(message) ? [message] : partial?.original === message ? [partial.message] : [],
    ),
  ];
  return {
    event,
    used: limit - remaining,
    omitted: messages.length - selected.size,
    admitted: {
      suffixLengths: history.map((message) => {
        const kept = selected.has(message)
          ? message
          : partial?.original === message
            ? partial.message
            : undefined;
        return kept?.content[0]?.text.length ?? 0;
      }),
      agentResults: Boolean(input.historyBrief && selected.has(messages[briefs - 1]!)),
    },
  };
}

function contextBudget(input: LiveConnect, window: number): number {
  return Math.floor(window * contextBridgeRatio(input.contextRenewalRatio));
}

function fitSuffix(message: Message, fits: (message: Message) => boolean): Message | undefined {
  const part = message.content[0]!;
  const characters = Array.from(part.text);
  let low = 0;
  let high = characters.length;
  let best: Message | undefined;
  while (high - low > 1) {
    const length = Math.floor((high + low) / 2);
    const candidate = {
      ...message,
      content: [{ ...part, text: characters.slice(-length).join('') }],
    };
    if (fits(candidate)) {
      best = candidate;
      low = length;
    } else high = length;
  }
  return best;
}
