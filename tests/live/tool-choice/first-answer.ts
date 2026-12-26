/**
 * Is the start of the first answer of a call there? The model says a given sentence. What the page
 * received is recorded, transcribed again and compared, and the app's playback element must have
 * played from the first sound on.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { waveOf } from '../pcm-wave';
import { captureRate, type Capture, type CapturedAudio, type Held } from './capture';
import { firstAnswerUtterance, sentences, type Utterance } from './cases';
import { probeProviders, type ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest, type Runtime } from './session';
import type { InputMode } from './speech';
import { transcriptionUsd, type Transcribe } from './transcribe';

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

/** One source of the answer. */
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
  /** The app's playback element did not play at the start. */
  held: Held | null;
  /** The browser played the sentence from its first word. Null: the run could not tell. */
  complete: boolean | null;
}

/** About -40 dBFS: above the noise of a decoder, below any voice. */
export const audible = 328;

interface Span {
  asked: number;
}
interface Recorded {
  heard: Heard;
  /** Present while there is something to transcribe. */
  wave?: Uint8Array<ArrayBuffer>;
}

/**
 * Writes one source of the answer. It is taken from the start of the recording, not only from the
 * request on.
 */
async function keep(audio: CapturedAudio | null, span: Span, path: string): Promise<Recorded> {
  const none: Heard = { text: null, missing: null, firstSoundMs: null, file: null };
  if (!audio?.samples.length) return { heard: none };
  const { samples } = audio;
  const wave = waveOf(samples);
  await Bun.write(path, wave);
  const first = samples.findIndex((value) => Math.abs(value) > audible);
  if (first < 0) return { heard: { ...none, text: '', file: path } };
  const began = audio.startMs + (first * 1000) / captureRate;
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
  answer?: Answer;
  codec: string;
  /** What the page reported about the answer and what it muted or held, on its own clock. */
  diagnostics: object[];
  /** Paid beside the call for the recordings. */
  transcriptionUsd: number;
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

/** Null without a playback element that held the start back and without a transcript to judge. */
function completeness(played: Heard, capture: Capture | undefined): boolean | null {
  // A second connection is not recorded, so its silence says nothing about the start.
  if (capture?.replaced) return null;
  if (capture?.held) return false;
  return played.missing ? played.missing.length === 0 : null;
}

interface Compared {
  answer: Answer;
  transcriptionUsd: number;
}

/**
 * Both recordings are on disk before the first transcription, which can fail. Words that are
 * missing get a second opinion on the same recording before they count as lost, and then what
 * arrived is transcribed too.
 */
async function compare(
  request: FirstAnswerRequest,
  { utterance, at, said }: Asked,
  capture: Capture | undefined,
  errors: string[],
): Promise<Compared> {
  const span = { asked: at + spokenMs(request, utterance) };
  const file = (source: string) => join(request.folder, `${request.name}-${source}.wav`);
  const recorded = {
    played: await keep(capture?.played ?? null, span, file('played')),
    delivered: await keep(capture?.delivered ?? null, span, file('delivered')),
  };
  const expected = sentences[request.language];
  let cost = 0;
  const check = async ({ heard, wave }: Recorded): Promise<Heard> => {
    let { text } = heard;
    if (wave) {
      // A 16 bit wave file has 44 bytes of header. A refused request can be billed all the same.
      cost += transcriptionUsd((wave.length - 44) / 2, captureRate);
      text = await request.transcribe(wave, request.language).catch((error: unknown) => {
        errors.push(error instanceof Error ? error.message : String(error));
        return null;
      });
    }
    return { ...heard, text, missing: text === null ? null : missingStart(expected, text) };
  };
  let played = await check(recorded.played);
  let delivered = recorded.delivered.heard;
  if (played.missing?.length) {
    played = await check(recorded.played);
    if (played.missing?.length) delivered = await check(recorded.delivered);
  }
  const held = capture?.held ?? null;
  const complete = completeness(played, capture);
  return {
    answer: { expected, said, played, delivered, held, complete },
    transcriptionUsd: cost,
  };
}

export async function runFirstAnswer(request: FirstAnswerRequest): Promise<FirstAnswerResult> {
  const utterance = firstAnswerUtterance(request.language);
  const asked: Asked = { utterance, at: 0, said: '' };
  let capture: Capture | undefined;
  let reports: object[] = [];
  let runtime: Runtime | undefined;
  mkdirSync(request.folder, { recursive: true });
  const call = await runCall(request, {
    servers: [],
    turns: 1,
    prepare: (started) => (runtime = started),
    async talk(caller) {
      try {
        asked.at = Date.now();
        asked.said = (await caller.say(utterance)).answer;
      } finally {
        capture = await caller.capture();
        reports = diagnostics(runtime!);
      }
    },
  });
  const errors = [...call.errors, ...(capture?.errors ?? ['No recording of the page'])];
  // Without a request there is no answer to compare.
  const compared = asked.at
    ? await compare(request, asked, capture, errors).catch((error: unknown) => {
        errors.push(error instanceof Error ? error.message : String(error));
        return undefined;
      })
    : undefined;
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
    language: request.language,
    ...(request.voice && { voice: request.voice }),
    input: request.input,
    ...call,
    errors,
    ...(compared && { answer: compared.answer }),
    codec: capture?.codec ?? '',
    diagnostics: reports,
    transcriptionUsd: compared?.transcriptionUsd ?? 0,
  };
}
