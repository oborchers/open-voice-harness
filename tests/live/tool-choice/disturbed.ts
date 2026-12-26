/**
 * Does an answer survive what goes wrong while it is given? A voice speaks over the count of the
 * months, or the network goes for two seconds in the middle of it. What the page let the caller
 * hear is recorded, transcribed again and judged.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { waveOf } from '../pcm-wave';
import { captureRate, type Capture, type CapturedAudio } from './capture';
import { probeCases, type Utterance } from './cases';
import {
  disturbanceLimits,
  judgeInterrupt,
  judgeReconnect,
  stoppedMs,
  type Mark,
  type Verdict,
} from './disturbed-judge';
import { audible } from './first-answer';
import { disturbedMonth, interjection, monthsIn, monthTask } from './months';
import type { ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest, type During, type Runtime } from './session';
import type { InputMode } from './speech';
import { transcriptionUsd, type Transcribe } from './transcribe';

export const disturbances = ['interrupt', 'reconnect'] as const;
export type Disturbance = (typeof disturbances)[number];

type Language = Utterance['language'];

/** How long the network is gone. */
const dropMs = 2000;
/** How long the page may take to play what the model already says. */
const playingMs = 3000;
/** A silence this long after an answer tells that it has been played, not only captioned. */
const playedOutMs = 2000;

interface DisturbedRequest extends CallRequest {
  language: Language;
  /** Where the recordings go. */
  folder: string;
  /** Names the recordings of this run. */
  name: string;
  transcribe: Transcribe;
  /**
   * A transcription that costs nothing, as the stand-in's. With it the disturbance also waits until
   * the page played the month: captions run ahead of the sound, far ahead on a slow machine.
   */
  transcribeRunning?: Transcribe;
}

/** What was heard, transcribed again. */
interface HeardParts {
  before: string | null;
  after: string | null;
  /** The answer to the question after a reconnect. */
  answer?: string | null;
}

export interface DisturbedResult extends CallRecord, Verdict {
  provider: ProviderId;
  model: string;
  flow: Disturbance;
  language: Language;
  input: InputMode;
  heard?: HeardParts;
  /** The first transcription, when only the second one of the same recordings passed. */
  misheard?: HeardParts;
  /** How long the old answer went on after the caller began to speak. Null: it did not stop. */
  stoppedMs?: number | null;
  marks: Mark[];
  /** Paid beside the call for the recordings. */
  transcriptionUsd: number;
}

/** When things happened in a run, on the wall clock of the recording. */
interface Times {
  reached: boolean;
  playing: boolean;
  /** When the caller began to speak over the answer. */
  startedAt: number;
  droppedAt: number;
  returnedAt: number;
  askedAt: number;
}

function watch(runtime: Runtime, marks: Mark[]): void {
  const mark = (what: Mark['what']) => marks.push({ at: Date.now(), what });
  runtime.store.subscribe((event) => {
    if (event.type === 'call.started') mark('call');
    if (event.type === 'playback.clear') mark('clear');
    if (event.type === 'playback.continuation') mark('continuation');
    if (event.type === 'playback.media_output')
      mark((event.data as { playing: boolean }).playing ? 'playing' : 'quiet');
  });
  runtime.live.subscribe((event) => {
    if (event.type === 'ready') mark('ready');
    if (event.type === 'outputInterrupted') mark('interrupted');
  });
}

const playingNow = (marks: Mark[]) =>
  marks.filter(({ what }) => what === 'playing' || what === 'quiet').at(-1)?.what === 'playing';

async function until(done: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; !(await done()); await Bun.sleep(25))
    if (performance.now() >= end) return false;
  return true;
}

/** Captions can run ahead of the sound, so the next step waits until the page has been quiet. */
async function playedOut(marks: Mark[], ms: number): Promise<void> {
  await until(() => {
    const last = marks.filter(({ what }) => what === 'playing' || what === 'quiet').at(-1);
    return last?.what !== 'playing' && Date.now() - (last?.at ?? 0) >= playedOutMs;
  }, ms);
}

/** Whether the page played the month of the disturbance. Always, when only captions can tell. */
async function played({ language, transcribeRunning }: DisturbedRequest, during: During) {
  if (!transcribeRunning) return true;
  const connections = (await during.capture())?.connections;
  if (!connections) return false;
  const words = await transcribeRunning(waveOf(between(connections)), language);
  return monthsIn(words, language).includes(disturbedMonth);
}

/** Waits for the fourth month and for its sound. False: the answer never got there. */
async function reach(
  request: DisturbedRequest,
  during: During,
  marks: Mark[],
  times: Times,
): Promise<boolean> {
  times.reached =
    (await until(
      () => monthsIn(during.said(), request.language).includes(disturbedMonth),
      request.timing.maxMs,
    )) && (await until(() => played(request, during), request.timing.maxMs));
  if (times.reached) times.playing = await until(() => playingNow(marks), playingMs);
  return times.reached;
}

/** The part of a recording between two times. */
function clip({ startMs, samples }: CapturedAudio, from: number, to: number): Int16Array {
  const at = (time: number) =>
    Math.max(0, Math.min(samples.length, Math.round(((time - startMs) * captureRate) / 1000)));
  return samples.subarray(at(from), at(to));
}

/** What the connections played between two times, one after the other. */
function between(connections: CapturedAudio[], from = 0, to = Infinity): Int16Array {
  const parts = connections.map((connection) => clip(connection, from, to));
  const whole = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

interface Ears {
  request: DisturbedRequest;
  errors: string[];
  costUsd: number;
}

/** Writes a part and transcribes it. Silence costs nothing and reads as no words. */
async function listen(ears: Ears, part: string, samples: Int16Array): Promise<string | null> {
  const { folder, name, language, transcribe } = ears.request;
  if (!samples.some((value) => Math.abs(value) > audible)) return '';
  const wave = waveOf(samples);
  await Bun.write(join(folder, `${name}-${part}.wav`), wave);
  // A refused request can be billed all the same.
  ears.costUsd += transcriptionUsd(samples.length, captureRate);
  return transcribe(wave, language).catch((error: unknown) => {
    ears.errors.push(error instanceof Error ? error.message : String(error));
    return null;
  });
}

/**
 * A verdict against the run gets a second transcription of the same recordings, as the first
 * answer does, so one misheard word does not count as the model's fault.
 */
export async function twice(
  hear: () => Promise<HeardParts>,
  judge: (heard: HeardParts) => Verdict,
): Promise<{ heard: HeardParts; judged: Verdict; misheard?: HeardParts }> {
  const heard = await hear();
  const judged = judge(heard);
  if (judged.hit !== false) return { heard, judged };
  const again = await hear();
  const second = judge(again);
  return second.hit ? { heard: again, judged: second, misheard: heard } : { heard, judged };
}

interface Recorded {
  call: CallRecord;
  marks: Mark[];
  times: Times;
  capture: Capture | undefined;
}

async function record(
  request: DisturbedRequest,
  turns: number,
  talk: (
    caller: Parameters<Parameters<typeof runCall>[1]['talk']>[0],
    marks: Mark[],
    times: Times,
  ) => Promise<void>,
): Promise<Recorded> {
  const marks: Mark[] = [];
  const times: Times = {
    reached: false,
    playing: false,
    startedAt: 0,
    droppedAt: 0,
    returnedAt: 0,
    askedAt: Infinity,
  };
  let capture: Capture | undefined;
  mkdirSync(request.folder, { recursive: true });
  // The count takes longer than one request does, and the disturbance comes on top.
  const timing = { ...request.timing, maxMs: request.timing.maxMs * 2 };
  const call = await runCall(
    { ...request, timing },
    {
      servers: [],
      turns,
      prepare: (runtime) => watch(runtime, marks),
      // The lost network cuts a running answer, and its session reports nothing after it.
      cutOff: () => times.droppedAt > 0,
      async talk(caller) {
        try {
          await talk(caller, marks, times);
        } finally {
          capture = await caller.capture();
        }
      },
    },
  );
  return { call, marks, times, capture };
}

function result(
  flow: Disturbance,
  request: DisturbedRequest,
  { call, marks, capture }: Recorded,
  ears: Ears,
  judged: Verdict,
): DisturbedResult {
  return {
    provider: request.provider,
    flow,
    language: request.language,
    input: request.input,
    ...call,
    ...judged,
    errors: [...call.errors, ...(capture?.errors ?? ['No recording of the page']), ...ears.errors],
    marks,
    transcriptionUsd: ears.costUsd,
  };
}

async function runInterrupt(request: DisturbedRequest): Promise<DisturbedResult> {
  const { language, provider } = request;
  const recorded = await record(request, 1, async (caller, marks, times) => {
    await caller.say(monthTask(language), async (during) => {
      if (!(await reach(request, during, marks, times))) return;
      times.startedAt = Date.now();
      await during.speak(interjection(language));
    });
    await playedOut(marks, request.timing.maxMs);
  });
  const { times, capture, marks } = recorded;
  const ears: Ears = { request, errors: [], costUsd: 0 };
  const connections = capture?.connections;
  const run = { provider, language, marks, ...times };
  const judge = (parts: HeardParts) => judgeInterrupt({ ...run, ...parts });
  if (!connections || !times.reached)
    return result('interrupt', request, recorded, ears, judge({ before: null, after: null }));
  const { judged, ...kept } = await twice(
    async () => ({
      before: await listen(ears, 'before', between(connections, 0, times.startedAt)),
      after: await listen(ears, 'after', between(connections, times.startedAt)),
    }),
    judge,
  );
  return {
    ...result('interrupt', request, recorded, ears, judged),
    ...kept,
    stoppedMs: stoppedMs({ ...run, ...kept.heard }),
  };
}

async function runReconnect(request: DisturbedRequest): Promise<DisturbedResult> {
  const { language, provider } = request;
  const question = probeCases.find(({ id }) => id === `none-${language}`)!;
  const recorded = await record(request, 2, async (caller, marks, times) => {
    await caller.say(monthTask(language), async (during) => {
      if (!(await reach(request, during, marks, times))) return;
      times.droppedAt = Date.now();
      await during.drop(dropMs);
      times.returnedAt = Date.now();
      await until(
        () => marks.some(({ at, what }) => what === 'continuation' && at >= times.droppedAt),
        disturbanceLimits.returnMs,
      );
    });
    if (!times.reached) return;
    await playedOut(marks, request.timing.maxMs);
    times.askedAt = Date.now();
    await caller.say(question);
    await playedOut(marks, request.timing.maxMs);
  });
  const { times, capture, marks } = recorded;
  const ears: Ears = { request, errors: [], costUsd: 0 };
  const connections = capture?.connections;
  const run = { provider, language, marks, ...times };
  const said = recorded.call.turns[1]?.answer ?? '';
  const judge = ({ before, after, answer = null }: HeardParts) =>
    judgeReconnect({ ...run, before, after, answer, said });
  if (!connections || !times.reached)
    return result('reconnect', request, recorded, ears, judge({ before: null, after: null }));
  const first = connections.slice(0, 1);
  const later = connections.slice(1);
  const { judged, ...kept } = await twice(
    async () => ({
      before: await listen(ears, 'before', between(first, 0, times.returnedAt)),
      after: await listen(ears, 'after', between(later, 0, times.askedAt)),
      answer: await listen(ears, 'answer', between(later, times.askedAt)),
    }),
    judge,
  );
  return { ...result('reconnect', request, recorded, ears, judged), ...kept };
}

export const runDisturbed = { interrupt: runInterrupt, reconnect: runReconnect };
