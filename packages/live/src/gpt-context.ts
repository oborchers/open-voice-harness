import { contextBridgeRatio } from '@ovh/core/contracts';
import type { LiveConnect, LiveRecordingHistory } from '@ovh/core/contracts';
import { appendTokenCount, countAppendTokens } from './gpt-injection';
import { gptStartupInstructionBudget, assertLiveInstructionLimit } from './instruction-budget';
import { startup } from './protocol';

type Startup = ReturnType<typeof startup>;
type Message = Startup['session']['input'][number];

export function startupContext(
  input: LiveConnect,
  window: number,
  overflow: readonly string[] = [],
): { event: Startup; used: number; omitted: number; admitted?: LiveRecordingHistory } {
  const limit = startupBudget(input, window, overflow);
  const event = startup(input);
  const messages = event.session.input;
  event.session.input = [];
  const tokens = (message: Message) => countAppendTokens(JSON.stringify(message) + ',');
  const overhead = countAppendTokens(JSON.stringify(event));
  const used = overhead + messages.reduce((total, message) => total + tokens(message), 0);
  if (used <= limit) {
    event.session.input = messages;
    return { event, used, omitted: 0 };
  }

  const notice: Message = {
    type: 'message',
    role: 'developer',
    content: [
      {
        type: 'input_text',
        text: 'Some saved context did not fit the model context window. Do not assume what was omitted.',
      },
    ],
  };
  if (overhead + tokens(notice) > limit)
    throw new Error('GPT-Live setup exceeds the model context window');
  let remaining = limit - overhead - tokens(notice);
  const selected = new Set<Message>();
  const include = (message: Message) => {
    const size = tokens(message);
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
    const suffix = fitSuffix(message, (candidate) => tokens(candidate) <= remaining);
    if (suffix) {
      remaining -= tokens(suffix);
      partial = { original: message, message: suffix };
    }
    break;
  }
  for (const message of messages.slice(stateAndSummary, briefs)) include(message);
  event.session.input = [
    notice,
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

function startupBudget(input: LiveConnect, window: number, overflow: readonly string[]): number {
  assertLiveInstructionLimit('gpt-live', input.instructions, gptStartupInstructionBudget);
  // Reserve room for the trusted continuation within the normal startup budget.
  return (
    Math.floor(window * contextBridgeRatio(input.contextRenewalRatio)) - appendTokenCount(overflow)
  );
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
