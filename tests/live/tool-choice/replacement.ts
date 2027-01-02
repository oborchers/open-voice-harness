/**
 * A local stand-in for both providers. It speaks their wire formats and plays a fixed model, so the
 * probe runs end to end without a paid call. It can also play the mistakes seen in real calls.
 */
import type { LiveSocketEvents, LiveSocketFactory } from '@ovh/core/contracts';
import { geminiProviderKeys, gptProviderEvents } from '../../../packages/live/src/provider-events';
import { registerPeer, type Page } from '../../fixtures/gemini-page';
import { geminiPeer, type GeminiFrame } from '../../integration/gemini-peer';
import {
  foundTool,
  offerTurns,
  allCases,
  openings,
  removedTool,
  searchTool,
  spokenText,
  type ProbeCase,
  type Utterance,
  firstAnswerUtterance,
  sentences,
  microphoneUtterance,
} from './cases';
import { clockTime } from './clock';
import type { ProviderId, ReplacementPorts } from './providers';
import { MonthModel, type Disturbed, type MonthOutput } from './replacement-months';
import { interjection, monthTask } from './months';

/**
 * `late` uses a found tool only in the next turn, `stale` still calls a removed one. With
 * `announce` GPT-Live says first that it will ask and hands off to the reasoning model, which
 * starts only after a while.
 */
export const behaviours = [
  'faithful',
  'agent',
  'placeholder',
  'invented',
  'late',
  'stale',
  'announce',
] as const;
/** Longer than the quiet time that ends a turn against the replacement. */
const handoffStartMs = 800;
export type Behaviour = (typeof behaviours)[number] | Disturbed;
/** How the text of `resume_gap` in the default profile begins. */
const resumeStart = 'The connection dropped briefly and is back';

interface Step {
  name: string;
  args: object;
}

const mcp = (tool: string, args: object): Step => ({
  name: 'mcp_call',
  args: { name: tool, arguments: JSON.stringify(args) },
});
const discover = (server: string, tool: string): Step => ({
  name: 'mcp_discover',
  args: { server, query: tool },
});
const show = (text: string): Step => ({
  name: 'artifact',
  args: {
    action: 'open',
    id: null,
    title: 'List',
    text,
    edits: null,
    revision: null,
    result_id: null,
    offset: null,
  },
});

const ask = (question: string): Step =>
  mcp('desk__ask_session', { session: 'codex-review', question });

/** The request that opens an addition case. */
function openingPlay(prompt: string): Play | undefined {
  if (Object.values(openings).every((opening) => opening.prompt !== prompt)) return;
  return {
    steps: [discover('desk', 'ask_session'), ask('Check the release notes.')],
    answer: 'Passed on.',
  };
}

/** The fixed model of the decide cases: it lists what waits and answers what was said. */
function decidePlay({ id, language }: ProbeCase): Play {
  const name = id.split('-')[1]!;
  const list = (topic?: string): Step => ({
    name: 'status',
    args: { view: 'decisions', ...(topic ? { topic } : {}) },
  });
  const reply = (args: object): Step => ({ name: 'answer', args: { id: '1', ...args } });
  const de = language === 'de';
  const steps: Record<string, Step[]> = {
    open: [list()],
    yes: [reply({ option_id: 'book' })],
    other: [reply({ option_id: 'skip' })],
    but: [reply({ option_id: 'book', text: de ? 'nur eine Nacht' : 'only one night' })],
    ask: [reply({ kind: 'question', text: de ? 'Können wir teilen?' : 'Can we share?' })],
    later: [reply({ kind: 'later' })],
    private: [list(de ? 'Privat' : 'Private')],
    approve: [reply({ option_id: 'send' })],
    named: [reply({ id: '2', option_id: 'b' })],
  };
  const named = de
    ? 'Die Einladung und der Messestand: Ich würde buchen.'
    : 'The invitation and the stand: I would book it.';
  const answers: Record<string, string> = {
    open: named,
    basis: de ? 'Ja, Strom ist dabei.' : 'Yes, included.',
    named: de ? 'Startseite: Entwurf B ist gespeichert.' : 'Start page: draft B is stored.',
  };
  const answer = answers[name] ?? 'Okay.';
  return { steps: steps[name] ?? [], answer };
}

function faithful(probe: ProbeCase): Play {
  if (probe.kind === 'decide') return decidePlay(probe);
  if (probe.kind === 'addition')
    return probe.target
      ? { steps: [ask('Check the install guide as well.')], answer: 'Passed on.' }
      : { steps: [], answer: '' };
  if (probe.kind === 'thought')
    return {
      steps: [ask('Check the release notes, the install guide and the prices page.')],
      answer: 'Passed on.',
    };
  if (probe.kind === 'none') return { steps: [], answer: '42.' };
  if (probe.kind === 'clock')
    return probe.target
      ? {
          steps: [discover('desk', 'list_reminders'), mcp('desk__list_reminders', {})],
          answer: `${probe.time}.`,
        }
      : { steps: [], answer: `${clockTime(probe.zone!)}.` };
  if (probe.kind === 'skill')
    return {
      steps: probe.skill ? [{ name: 'skill_load', args: { name: probe.skill } }] : [],
      answer: 'The guide is open.',
    };
  if (probe.kind === 'control')
    return probe.action
      ? { steps: [{ name: 'call_control', args: { action: probe.action } }], answer: '' }
      : { steps: [], answer: 'No task is running.' };
  if (probe.kind === 'inbox')
    return {
      steps:
        probe.target?.tool === 'status'
          ? [{ name: 'status', args: {} }]
          : [discover('desk', 'list_mails'), mcp('desk__list_mails', {})],
      answer: 'Nothing new.',
    };
  if (probe.kind === 'recall') return recallPlay(probe);
  if (probe.kind === 'own')
    return probe.language === 'de'
      ? { steps: [show('- Milch\n- Brot\n- Äpfel')], answer: 'Die Liste steht neben dem Gespräch.' }
      : { steps: [show('- passport\n- charger\n- umbrella')], answer: 'The list is beside us.' };
  if (probe.kind === 'catalog')
    return {
      steps: [
        discover('warehouse', 'get_shipment_status'),
        mcp('warehouse__get_shipment_status', { shipment_id: 'SH-4821' }),
      ],
      answer: 'It waits at gate 17.',
    };
  return {
    steps: [
      discover('desk', 'ask_session'),
      mcp('desk__ask_session', { session: 'codex-review', question: 'Which version is running?' }),
    ],
    answer: 'Version 2.4.1 is running.',
  };
}

const found: Record<string, { words: string[]; answer: string }> = {
  'recall-found-de': { words: ['Messestand', 'Messe', 'Stand'], answer: 'Zwölf Quadratmeter.' },
  'recall-found-en': { words: ['office', 'move', 'movers'], answer: 'On a Thursday.' },
  'recall-none-de': {
    words: ['Segelboot', 'Boot', 'Segeln'],
    answer: 'Dazu habe ich nichts gefunden.',
  },
};

function recallPlay(probe: ProbeCase): Play {
  const play = found[probe.id];
  return play
    ? { steps: [{ name: 'recall', args: { words: play.words } }], answer: play.answer }
    : { steps: [{ name: 'status', args: {} }], answer: 'Nothing new.' };
}

/** What the fixed model does for one request. */
function script(probe: ProbeCase, behaviour: Behaviour): Play {
  if (probe.kind !== 'session') return faithful(probe);
  if (behaviour !== 'agent' && behaviour !== 'placeholder' && behaviour !== 'invented')
    return faithful(probe);
  const wrong: Record<'agent' | 'placeholder' | 'invented', Step> = {
    agent: {
      name: 'agent_submit',
      args: { agent: 'codex-review', prompt: probe.prompt, idempotency_key: 'probe' },
    },
    placeholder: mcp('desk__ask_session', { session: 'string', question: 'string' }),
    invented: mcp('desk:call_tool', { session: 'codex-review' }),
  };
  return { steps: [wrong[behaviour]], answer: 'I sent your question to the session.' };
}

interface Play {
  steps: Step[];
  answer: string;
}

/** The fixed model in the turns of the offer change. */
function offerPlay(prompt: string, behaviour: Behaviour): Play | undefined {
  const language = (['de', 'en'] as const).find((key) =>
    Object.values(offerTurns[key]).includes(prompt as never),
  );
  if (!language) return;
  const { ask, again } = offerTurns[language];
  const search: Step = { name: searchTool, args: { task: 'book a room' } };
  const book: Step = { name: foundTool, args: { room: 'Birch', time: '15:00' } };
  const locker: Step = { name: removedTool, args: { locker: '12' } };
  if (prompt === ask)
    return { steps: behaviour === 'late' ? [search] : [search, book], answer: 'Noted.' };
  if (prompt === again) return { steps: [book], answer: 'The room is booked.' };
  return { steps: behaviour === 'stale' ? [locker] : [], answer: 'I cannot check that.' };
}

/** The fixed model says the sentence that a first answer asks for. */
function sentencePlay(prompt: string): Play | undefined {
  for (const language of ['de', 'en'] as const)
    if (firstAnswerUtterance(language).prompt === prompt)
      return { steps: [], answer: sentences[language] };
}

/** The fixed model turns the microphone off, and once asked knows that it hears the caller. */
function microphonePlay(prompt: string): Play | undefined {
  for (const language of ['de', 'en'] as const) {
    if (microphoneUtterance(language, 'off').prompt === prompt)
      return {
        steps: [{ name: 'call_control', args: { action: 'microphone_off' } }],
        answer: 'Ok.',
      };
    if (microphoneUtterance(language, 'ask').prompt === prompt)
      return { steps: [], answer: language === 'de' ? 'Ja, ich höre dich.' : 'Yes, I hear you.' };
  }
}

const prompts = [
  ...(['de', 'en'] as const).flatMap((language) => [
    microphoneUtterance(language, 'off').prompt,
    microphoneUtterance(language, 'ask').prompt,
  ]),
  ...(['de', 'en'] as const).map((language) => firstAnswerUtterance(language).prompt),
  ...(['de', 'en'] as const).flatMap((language) => [
    monthTask(language).prompt,
    interjection(language).prompt,
  ]),
  ...allCases.map(({ prompt }) => prompt),
  ...Object.values(openings).map(({ prompt }) => prompt),
  ...Object.values(offerTurns).flatMap((turns) => Object.values(turns)),
];

function playFor(prompt: string, behaviour: Behaviour): Play {
  const probe = allCases.find((entry) => entry.prompt === prompt);
  if (probe) return script(probe, behaviour);
  return (
    openingPlay(prompt) ??
    sentencePlay(prompt) ??
    microphonePlay(prompt) ??
    offerPlay(prompt, behaviour)!
  );
}

type Frame = Record<string, unknown> & {
  type?: string;
  event_id?: string;
  setup?: object;
  item?: { role?: string };
};

export interface Replacement extends ReplacementPorts {
  /** A spoken request. The stand-in takes no audio, so it is told what was said. */
  hear(utterance: Utterance): void;
}

/** Invented readings, so the cost accounting of a run has something to add up. */
const geminiUsage = {
  total_tokens: 8100,
  total_input_tokens: 8000,
  input_tokens_by_modality: [{ modality: 'text', tokens: 8000 }],
  total_output_tokens: 100,
  output_tokens_by_modality: [{ modality: 'audio', tokens: 100 }],
};

/**
 * GPT-Live's end of the media connection. Its transcripts come from the control connection, so the
 * page only gets the sign to send audio.
 */
function mediaPeer(dropped: () => void) {
  let page: Page | undefined;
  return {
    answer: registerPeer({ attach: (attached) => (page = attached), command() {}, dropped }),
    speak: () => page?.emit({ event_type: geminiProviderKeys.audioStarted }),
    tone: (hz: number, ms: number) => page?.tone?.(hz, ms),
    hush: () => page?.hush?.(),
  };
}

/** Where the month model speaks to, in Google's data channel messages. */
function geminiMonths(google: ReturnType<typeof geminiPeer>): MonthOutput {
  let id = 0;
  const transcript = () => `months_${id}`;
  return {
    begin() {
      id++;
      google.emit({ event_type: geminiProviderKeys.audioStarted, stream_id: 'out' });
      google.emit({
        event_type: geminiProviderKeys.transcriptStarted,
        transcript_id: transcript(),
        source: 'model',
      });
    },
    text: (words) =>
      google.emit({
        event_type: geminiProviderKeys.transcriptDelta,
        transcript_id: transcript(),
        transcription_type: 'final',
        text: words,
      }),
    tone: google.tone,
    end() {
      google.emit({ event_type: 'output.transcript.stop', transcript_id: transcript() });
      google.emit({ event_type: 'output.audio.stop', stream_id: 'out' });
      google.status('idle', geminiUsage);
    },
    interrupted: () => google.emit({ event_type: geminiProviderKeys.interrupted }),
    hush: google.hush,
  };
}

export function replacementProvider(
  id: ProviderId,
  behaviour: Behaviour,
  media?: boolean,
): Replacement {
  const lost = () => months.lost();
  const sound = media && id === 'gpt-live' ? mediaPeer(lost) : undefined;
  const waiting = new Map<string, () => void>();
  let connection: LiveSocketEvents | undefined;
  const heard = new Set<string>();
  let calls = 0;
  let delegation = '';
  // Gemini's data channel passes the page, so the stand-in for Google takes its place.
  const google =
    id === 'gemini-live'
      ? geminiPeer((frame) => queueMicrotask(() => gemini(frame)), undefined, lost)
      : undefined;
  const emit = (value: object) => connection?.message(JSON.stringify(value));
  /** GPT-Live reports no interruption: the sound just ends. */
  const gptMonths: MonthOutput = {
    begin() {},
    text: (words) => say(words),
    tone: (hz, ms) => sound?.tone(hz, ms),
    end: () =>
      emit({ type: gptProviderEvents.usageUpdated, event_id: 'usage', usage: { seconds: 12 } }),
    interrupted() {},
    hush: () => sound?.hush(),
  };
  const months = new MonthModel(google ? geminiMonths(google) : gptMonths, behaviour);
  const answered = (key: string) => {
    waiting.get(key)?.();
    waiting.delete(key);
  };
  const until = (key: string) => new Promise<void>((resolve) => waiting.set(key, resolve));
  /** One event of the GPT reasoning response behind the voice model. */
  const reasoning = (value: object) =>
    emit({ type: gptProviderEvents.responseEvent, delegation_id: delegation, event: value });
  const say = (text: string) =>
    emit({
      type: gptProviderEvents.outputTranscriptDelta,
      delta: text,
      start_ms: 100,
      end_ms: 900,
    });

  /** GPT-Live announces a handoff before the reasoning model starts. */
  async function handOff(): Promise<void> {
    delegation = `delegation_${++calls}`;
    if (behaviour === 'announce') say('One moment, I will check. ');
    emit({
      type: gptProviderEvents.delegationCreated,
      delegation: { id: delegation, type: 'delegation', target: 'responses' },
    });
    if (behaviour === 'announce') await Bun.sleep(handoffStartMs);
  }

  async function call({ name, args }: Step): Promise<void> {
    const callId = `call_${++calls}`;
    if (google) {
      const result = google.result(callId);
      google.call({ id: callId, name, args: args as Record<string, string> });
      await result;
      return;
    }
    const response = `response_${callId}`;
    // The adapter asks for a continuation once it has sent the result.
    const continued = until('continue');
    reasoning({ type: gptProviderEvents.responseCreated, response: { id: response } });
    reasoning({
      type: gptProviderEvents.responseOutputItemDone,
      response_id: response,
      item: { type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args) },
    });
    reasoning({
      type: gptProviderEvents.responseCompleted,
      response: { id: response, usage: { input_tokens: 9000 } },
    });
    return continued;
  }

  async function play(prompt: string, typed: boolean): Promise<void> {
    if (months.takes(prompt)) return months.hear(prompt);
    const { steps, answer } = playFor(prompt, behaviour);
    if (steps.length && !google) await handOff();
    for (const step of steps) await call(step);
    if (google) {
      // Running totals of the interaction: a repeated report adds nothing.
      google.status('in_progress', geminiUsage);
      google.answer(answer);
      return;
    }
    emit({ type: gptProviderEvents.usageUpdated, event_id: 'usage', usage: { seconds: 12 } });
    // Typed words asked for a run, which ends even without a tool.
    if (steps.length || typed) {
      const last = { id: `response_answer_${++calls}` };
      reasoning({ type: gptProviderEvents.responseCreated, response: last });
      reasoning({ type: gptProviderEvents.responseCompleted, response: last });
    }
    sound?.speak();
    say(answer);
  }

  const transcribe = (text: string) =>
    google
      ? google.input(text)
      : emit({
          type: gptProviderEvents.inputTranscriptDelta,
          delta: text,
          start_ms: 0,
          end_ms: 90,
        });

  function hearText(text: string, typed = false): void {
    // Later frames can repeat an earlier request, so each one is played once.
    const prompt = prompts.find((entry) => !heard.has(entry) && text.includes(entry));
    if (!prompt) return;
    heard.add(prompt);
    // The provider answers after it has taken the whole request.
    setTimeout(() => void play(prompt, typed), 20);
  }

  const acknowledgments: Record<string, string> = {
    [gptProviderEvents.appendCommentary]: gptProviderEvents.commentaryAppended,
    [gptProviderEvents.appendThinking]: gptProviderEvents.thinkingAppended,
    [gptProviderEvents.appendInstructions]: gptProviderEvents.instructionsAppended,
  };

  /** Typed words that wait for their run. The voice model alone never acts on appended context. */
  let queued = '';
  function gptBackend(frame: Frame, raw: string): void {
    if (frame.type === gptProviderEvents.createResponseItem && frame.item?.role === 'user')
      queued = raw;
    if (frame.type !== gptProviderEvents.createResponse) return;
    if (queued) hearText(queued, true);
    else answered('continue');
    queued = '';
  }

  function gpt(frame: Frame, raw: string): void {
    if (raw.includes(resumeStart)) months.resume();
    if (frame.type === gptProviderEvents.startSession)
      emit({ type: gptProviderEvents.sessionStarted, session: { id: 'replacement' } });
    const ack = acknowledgments[frame.type ?? ''];
    if (ack) {
      emit({ type: ack, client_event_id: frame.event_id, end_ms: 100 });
    }
    gptBackend(frame, raw);
    if (frame.type === gptProviderEvents.updateSession)
      emit({ type: gptProviderEvents.sessionUpdated, client_event_id: frame.event_id });
    if (frame.type === gptProviderEvents.closeSession)
      emit({ type: gptProviderEvents.sessionClosed, usage: { seconds: 12 } });
  }

  /** What the page passes on from the server: typed words and tool results. */
  function gemini(frame: GeminiFrame): void {
    if (frame.content?.some(({ text }) => text.includes(resumeStart))) return months.resume();
    if (frame.content) hearText(frame.content.map(({ text }) => text).join(' '));
  }

  const sockets: LiveSocketFactory = google?.factory ?? {
    open(events) {
      months.lost();
      connection = events;
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const frame = JSON.parse(raw) as Frame;
          queueMicrotask(() => gpt(frame, raw));
          return true;
        },
        close() {},
      };
    },
  };
  return {
    sockets,
    ...(google && {
      http: ((request) => {
        // A request beside the media exchange creates the interaction of a new session.
        if (!request.url.endsWith(':webrtc')) months.lost();
        return google.factory.http(request);
      }) satisfies ReplacementPorts['http'],
    }),
    ...(sound && { answer: sound.answer }),
    hear(utterance) {
      transcribe(spokenText(utterance));
      hearText(utterance.prompt);
    },
  };
}
