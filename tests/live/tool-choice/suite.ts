/** All runs of one invocation, under one cost limit. */
import { ProbeBudget, type Book, type Charge } from './budget';
import type { ProbeCase } from './cases';
import type { Connect } from './client';
import { disturbances, runDisturbed, type DisturbedResult, type Disturbance } from './disturbed';
import { runFirstAnswer, type FirstAnswerResult } from './first-answer';
import type { Keys } from './keys';
import { runOffer, type OfferResult } from './offer';
import { probeProviders, type ProviderId } from './providers';
import type { Behaviour } from './replacement';
import { summarize, summarizeOffers } from './report';
import { runOnce, type RunResult } from './run';
import type { CallRequest, Timing } from './session';
import type { InputMode } from './speech';
import { transcriptionKey, type Transcribe } from './transcribe';

export interface Suite {
  providers: ProviderId[];
  cases: ProbeCase[];
  /** Runs per provider, spread over the cases in turn. */
  runs: number;
  /** Runs of the offer change per provider, alternating between the languages. */
  offerRuns: number;
  /** Runs of the first answer per provider, alternating between the languages. */
  firstAnswer?: {
    runs: number;
    /** Runs one language only, so a process stays short. */
    language?: 'de' | 'en';
    /** Each run is made once with each of these voices, to compare them by ear. */
    voices?: string[];
    connect: Connect;
    transcribe: Transcribe;
    folder: string;
    run?: typeof runFirstAnswer;
  };
  /** Runs of each disturbance per provider, alternating between the languages. */
  disturbed?: Record<Disturbance, number> & {
    /** All runs in this language instead. */
    language?: 'de' | 'en';
    connect: Connect;
    transcribe: Transcribe;
    folder: string;
    run?: typeof runDisturbed;
  };
  maxUsd: number;
  /** Keeps the spend of real runs beyond this process. */
  book?: Book;
  keys: Keys;
  connect: Connect;
  timing: Timing;
  input: InputMode;
  recording: CallRequest['recording'];
  replacement?: Behaviour;
  /** Compares another model of the one provider with its default. */
  model?: string;
  /** The speech eagerness of GPT-Live 1.2 instead of the provider's default. */
  speechEagerness?: string;
  run?: typeof runOnce;
  offer?: typeof runOffer;
  progress?(line: string): void;
}

/** Errors in a row after which a provider is given up, so a broken setup costs little. */
const giveUpAfter = 3;

export function missingKeys({ providers, keys, replacement, firstAnswer, disturbed }: Suite) {
  if (replacement) return [];
  const wanted = providers.map((id): string => probeProviders[id].key);
  // The recordings of these flows are transcribed with an OpenAI model.
  if (firstAnswer?.runs || disturbed?.interrupt || disturbed?.reconnect)
    wanted.push(transcriptionKey);
  return [...new Set(wanted)].filter((name) => !keys.get(name));
}

interface Spent extends Charge {
  errors: string[];
}
export interface Job {
  /** Which runs share a dearest cost, and what one sets aside. */
  kind: 'case' | 'addition' | 'offer' | 'first-answer' | 'disturbed';
  run(request: CallRequest): Promise<Spent & { answered: boolean }>;
}

/**
 * The amounts of one run: at what cost its call ends, which is also what it counts without an upper
 * bound, and the most that the transcriptions of its recordings cost.
 */
export function runCost(provider: ProviderId, kind: Job['kind']) {
  const { reserveUsd, offerReserveUsd } = probeProviders[provider];
  // Both speak more than one turn.
  if (kind === 'offer' || kind === 'addition') return { callUsd: offerReserveUsd, extraUsd: 0 };
  // A disturbed run takes longer than another one, so it may not end at the cap of one.
  if (kind === 'disturbed') return { callUsd: 0.1, extraUsd: 0.04 };
  return { callUsd: reserveUsd, extraUsd: kind === 'first-answer' ? 0.012 : 0 };
}

export function caseJob(suite: Suite, probe: ProbeCase, results: RunResult[]): Job {
  return {
    kind: probe.opening ? 'addition' : 'case',
    async run(request) {
      const result = await (suite.run ?? runOnce)({ ...request, probe });
      results.push(result);
      const verdict = result.passed ? 'pass' : `FAIL ${result.failures.join(' ')}`;
      suite.progress?.(`${result.provider} ${result.case} ${verdict}`);
      return { ...result, answered: result.answer !== '' };
    },
  };
}

export function offerJob(suite: Suite, language: 'de' | 'en', offers: OfferResult[]): Job {
  return {
    kind: 'offer',
    async run(request) {
      const result = await (suite.offer ?? runOffer)({ ...request, language });
      offers.push(result);
      suite.progress?.(`${result.provider} offer-${result.language} ${result.called}`);
      return { ...result, answered: result.turns.some(({ answer }) => answer !== '') };
    },
  };
}

/** `number` tells the recordings of the runs of one language apart. */
export function disturbedJob(
  suite: Suite,
  flow: Disturbance,
  language: 'de' | 'en',
  number: number,
  results: DisturbedResult[],
): Job {
  const disturbed = suite.disturbed!;
  return {
    kind: 'disturbed',
    async run(request) {
      const result = await (disturbed.run ?? runDisturbed)[flow]({
        ...request,
        connect: disturbed.connect,
        media: true,
        language,
        folder: disturbed.folder,
        name: [request.provider, flow, language, number].join('-'),
        transcribe: disturbed.transcribe,
      });
      results.push(result);
      const verdict = result.hit === null ? 'NOT CHECKED' : result.hit ? 'pass' : 'FAIL';
      const why = result.failures.length ? ` ${result.failures.join(' ')}` : '';
      suite.progress?.(`${result.provider} ${flow}-${language} ${verdict}${why}`);
      return { ...result, answered: Boolean(result.heard?.before) };
    },
  };
}

export function answerJob(
  suite: Suite,
  language: 'de' | 'en',
  voice: string | undefined,
  number: number,
  results: FirstAnswerResult[],
): Job {
  const firstAnswer = suite.firstAnswer!;
  return {
    kind: 'first-answer',
    async run(request) {
      const result = await (firstAnswer.run ?? runFirstAnswer)({
        ...request,
        connect: firstAnswer.connect,
        media: true,
        language,
        folder: firstAnswer.folder,
        ...(voice && { voice }),
        name: [request.provider, language, request.input, voice, number].filter(Boolean).join('-'),
        transcribe: firstAnswer.transcribe,
      });
      results.push(result);
      const complete = result.answer?.complete;
      const verdict = complete ? 'complete' : complete === false ? 'NOT COMPLETE' : 'NOT CHECKED';
      const spoken = voice ? ` ${voice}` : '';
      suite.progress?.(`${result.provider} first-answer-${language}${spoken} ${verdict}`);
      return { ...result, answered: Boolean(result.answer?.said) };
    },
  };
}

/** The scored runs first, so a tight limit costs the experiment and not the verdict. */
function jobs(
  suite: Suite,
  results: RunResult[],
  offers: OfferResult[],
  firstAnswers: FirstAnswerResult[],
  disturbed: DisturbedResult[],
): Job[] {
  const alternate = (index: number) => (index % 2 ? 'en' : 'de');
  const voices = suite.firstAnswer?.voices ?? [undefined];
  return [
    ...Array.from({ length: suite.runs }, (_, index) =>
      caseJob(suite, suite.cases[index % suite.cases.length]!, results),
    ),
    ...Array.from({ length: suite.offerRuns }, (_, index) =>
      offerJob(suite, alternate(index), offers),
    ),
    ...Array.from({ length: (suite.firstAnswer?.runs ?? 0) * voices.length }, (_, index) =>
      answerJob(
        suite,
        suite.firstAnswer!.language ?? alternate(index),
        voices[index % voices.length],
        index + 1,
        firstAnswers,
      ),
    ),
    ...disturbances.flatMap((flow) =>
      Array.from({ length: suite.disturbed?.[flow] ?? 0 }, (_, index) =>
        disturbedJob(
          suite,
          flow,
          suite.disturbed!.language ?? alternate(index),
          index + 1,
          disturbed,
        ),
      ),
    ),
  ];
}

/** What every run of one provider gets. */
export function callRequest(suite: Suite, provider: ProviderId, maxCostUsd: number): CallRequest {
  return {
    provider,
    secret: () => suite.keys.get(probeProviders[provider].key),
    connect: suite.connect,
    timing: suite.timing,
    input: suite.input,
    recording: suite.recording,
    maxCostUsd,
    ...(suite.replacement ? { replacement: suite.replacement } : {}),
    ...(suite.model ? { model: suite.model } : {}),
    ...(suite.speechEagerness ? { speechEagerness: suite.speechEagerness } : {}),
  };
}

export async function runSuite(suite: Suite) {
  const missing = missingKeys(suite);
  if (missing.length) throw new Error(`Not set in the environment: ${missing.join(', ')}`);
  const budget = new ProbeBudget(suite.maxUsd, suite.book);
  const results: RunResult[] = [];
  const offers: OfferResult[] = [];
  const firstAnswers: FirstAnswerResult[] = [];
  const disturbed: DisturbedResult[] = [];
  let aborted: 'cost_limit' | 'repeated_errors' | undefined;
  for (const provider of suite.providers) {
    if (aborted === 'cost_limit') break;
    let failing = 0;
    for (const job of jobs(suite, results, offers, firstAnswers, disturbed)) {
      const { callUsd, extraUsd } = runCost(provider, job.kind);
      // Each kind keeps its own dearest run.
      const spender = job.kind === 'case' ? provider : `${provider} ${job.kind}`;
      const reserved = suite.replacement
        ? budget.reserve(spender, 0)
        : budget.reserve(spender, callUsd, extraUsd);
      if (reserved === undefined) {
        aborted = 'cost_limit';
        break;
      }
      // The adapter ends a call that would pass its cap.
      const spent = await job.run(callRequest(suite, provider, callUsd)).catch((error: unknown) => {
        budget.lose();
        throw error;
      });
      budget.charge(spender, spent, reserved);
      failing = spent.errors.length && !spent.answered ? failing + 1 : 0;
      if (failing >= giveUpAfter) {
        aborted = 'repeated_errors';
        break;
      }
    }
  }
  return {
    limitUsd: suite.maxUsd,
    chargedUsd: budget.spentUsd,
    ...(aborted ? { aborted } : {}),
    replacement: suite.replacement ?? null,
    input: suite.input,
    quietMs: suite.timing.quietMs,
    summaries: summarize(suite.providers, suite.runs, results),
    offerSummaries: suite.offerRuns ? summarizeOffers(suite.providers, offers) : [],
    results,
    offers,
    firstAnswers,
    disturbed,
  };
}
