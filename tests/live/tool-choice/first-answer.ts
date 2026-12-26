/**
 * Is the start of the first answer of a call there? The model says a given sentence, then a second
 * one as a comparison. What the page received is recorded, transcribed again and compared.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { waveOf } from '../pcm-wave';
import { captureRate, type Capture, type CapturedAudio } from './capture';
import { firstAnswerUtterance, sentences, type Utterance } from './cases';
import { probeProviders, type ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest, type Runtime } from './session';
import type { InputMode } from './speech';
import type { Transcribe } from './transcribe';

type Language = Utterance['language'];

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** The words of `expected` before the first one that `heard` holds, in the order of both. */
export function missingStart(expected: string, heard: string): string[] {
  const [wanted, got] = [words(expected), words(heard)];
  // The longest common run of words from each pair of positions on.
  const common = Array.from({ length: wanted.length + 1 }, () =>
    new Array<number>(got.length + 1).fill(0),
  );
  for (let i = wanted.length - 1; i >= 0; i--)
    for (let j = got.length - 1; j >= 0; j--)
      common[i]![j] =
        wanted[i] === got[j]
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  for (let i = 0, j = 0; i < wanted.length && j < got.length;) {
    if (wanted[i] === got[j]) return wanted.slice(0, i);
    if (common[i + 1]![j]! >= common[i]![j + 1]!) i++;
    else j++;
  }
  return wanted;
}

/** One source of one answer. */
export interface Heard {
  /** The new transcript of the recording, or null without a recording or a transcription. */
  text: string | null;
  /** The first words that are not in it. */
  missing: string[] | null;
  /** From the end of the request to the first audible sample. */
  firstSoundMs: number | null;
  file: string | null;
}
export interface Answer {
  expected: string;
  /** The transcript that the provider sent itself. */
  said: string;
  /** What the browser played, and what arrived before it could drop anything. */
  played: Heard;
  delivered: Heard;
  /** The browser played the sentence from its first word. Null: the run could not tell. */
  complete: boolean | null;
}

/** About -40 dBFS: above the noise of a decoder, below any voice. */
const audible = 328;

interface Span {
  from: number;
  to: number;
  asked: number;
}
interface Recorded {
  heard: Heard;
  /** Present while there is something to transcribe. */
  wave?: Uint8Array<ArrayBuffer>;
}

/** Writes the part of one source that belongs to one answer. */
async function keep(audio: CapturedAudio | null, span: Span, path: string): Promise<Recorded> {
  const none: Heard = { text: null, missing: null, firstSoundMs: null, file: null };
  if (!audio) return { heard: none };
  const at = (time: number) =>
    Math.max(0, Math.round(((time - audio.startMs) * captureRate) / 1000));
  const samples = audio.samples.subarray(at(span.from), at(span.to));
  if (!samples.length) return { heard: none };
  const wave = waveOf(samples);
  await Bun.write(path, wave);
  const first = samples.findIndex((value) => Math.abs(value) > audible);
  if (first < 0) return { heard: { ...none, text: '', file: path } };
  const began = audio.startMs + ((at(span.from) + first) * 1000) / captureRate;
  return { heard: { ...none, firstSoundMs: Math.round(began - span.asked), file: path }, wave };
}

export interface FirstAnswerRequest extends CallRequest {
  language: Language;
  /** Where the recordings go. */
  folder: string;
  /** Names the recordings of this run. */
  name: string;
  transcribe: Transcribe;
}
export interface FirstAnswerResult extends CallRecord {
  provider: ProviderId;
  model: string;
  language: Language;
  /** Set for a run that compares voices. */
  voice?: string;
  input: InputMode;
  answers: Answer[];
  codec: string;
  /** What the page reported about each answer and what it muted or held, on its own clock. */
  diagnostics: object[];
}

function diagnostics(runtime: Runtime): object[] {
  return runtime.store.events(0).flatMap(({ type, data }) => {
    const report = data as { time?: number; reception?: object; intervention?: object };
    if (type !== 'playback.diagnostic') return [];
    const { time, reception, intervention } = report;
    if (!reception && !intervention) return [];
    return [{ time, ...(reception ? { reception } : { intervention }) }];
  });
}

interface Asked {
  utterance: Utterance;
  at: number;
  said: string;
}

/** A request is heard when its recording has played. A typed one is there at once. */
const spokenMs = (request: CallRequest, utterance: Utterance) =>
  request.input === 'speech' ? (request.recording(utterance).length * 1000) / captureRate : 0;

/** Every recording is on disk before the first transcription, which can fail. */
async function recordings(
  request: FirstAnswerRequest,
  turns: Asked[],
  capture: Capture | undefined,
) {
  const kept = [];
  for (const [turn, { utterance, at, said }] of turns.entries()) {
    // The first answer is taken from the start of the recording, not only from the request on.
    const span = {
      from: turn ? at : 0,
      to: turns[turn + 1]?.at ?? Infinity,
      asked: at + spokenMs(request, utterance),
    };
    const file = (source: string) =>
      join(request.folder, `${request.name}-answer${turn + 1}-${source}.wav`);
    kept.push({
      said,
      played: await keep(capture?.played ?? null, span, file('played')),
      delivered: await keep(capture?.delivered ?? null, span, file('delivered')),
    });
  }
  return kept;
}

async function compare(
  request: FirstAnswerRequest,
  turns: Asked[],
  capture: Capture | undefined,
  errors: string[],
): Promise<Answer[]> {
  const answers: Answer[] = [];
  const kept = await recordings(request, turns, capture);
  for (const [turn, { said, ...sources }] of kept.entries()) {
    const expected = sentences[request.language][turn]!;
    const check = async ({ heard, wave }: Recorded): Promise<Heard> => {
      let { text } = heard;
      if (wave)
        text = await request.transcribe(wave, request.language).catch((error: unknown) => {
          errors.push(error instanceof Error ? error.message : String(error));
          return null;
        });
      return { ...heard, text, missing: text === null ? null : missingStart(expected, text) };
    };
    const played = await check(sources.played);
    const delivered = await check(sources.delivered);
    // A second connection is not recorded, so its silence says nothing about the start.
    const known = played.missing !== null && !capture?.replaced;
    const complete = known ? played.missing!.length === 0 : null;
    answers.push({ expected, said, played, delivered, complete });
  }
  return answers;
}

export async function runFirstAnswer(request: FirstAnswerRequest): Promise<FirstAnswerResult> {
  const turns: Asked[] = [];
  let capture: Capture | undefined;
  let reports: object[] = [];
  let runtime: Runtime | undefined;
  mkdirSync(request.folder, { recursive: true });
  const call = await runCall(request, {
    servers: [],
    turns: 2,
    prepare: (started) => (runtime = started),
    async talk(caller) {
      try {
        for (const turn of [0, 1] as const) {
          const utterance = firstAnswerUtterance(request.language, turn);
          const asked: Asked = { utterance, at: Date.now(), said: '' };
          turns.push(asked);
          asked.said = (await caller.say(utterance)).answer;
        }
      } finally {
        capture = await caller.capture();
        reports = diagnostics(runtime!);
      }
    },
  });
  const errors = [...call.errors, ...(capture?.errors ?? ['No recording of the page'])];
  const answers = await compare(request, turns, capture, errors).catch((error: unknown) => {
    errors.push(error instanceof Error ? error.message : String(error));
    return [];
  });
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
    language: request.language,
    ...(request.voice && { voice: request.voice }),
    input: request.input,
    ...call,
    errors,
    answers,
    codec: capture?.codec ?? '',
    diagnostics: reports,
  };
}
