/** All runs of one invocation, under one cost limit. */
import { ProbeBudget, type Charge } from './budget';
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
  keys: Keys;
  connect: Connect;
  timing: Timing;
  input: InputMode;
  recording: CallRequest['recording'];
  replacement?: Behaviour;
  /** Compares another model of the one provider with its default. */
  model?: string;
  run?: typeof runOnce;
  offer?: typeof runOffer;
  progress?(line: string): void;
}

/** Errors in a row after which a provider is given up, so a broken setup costs little. */
const giveUpAfter = 3;

function missingKeys({ providers, keys, replacement, firstAnswer, disturbed }: Suite): string[] {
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
interface Job {
  /** Which runs share a dearest cost, and what one sets aside. */
  kind: 'case' | 'offer' | 'first-answer' | 'disturbed';
  run(request: CallRequest): Promise<Spent & { answered: boolean }>;
}

/** The scored runs first, so a tight limit costs the experiment and not the verdict. */
function jobs(
  suite: Suite,
  results: RunResult[],
  offers: OfferResult[],
  firstAnswers: FirstAnswerResult[],
  disturbed: DisturbedResult[],
): Job[] {
  const scored: Job[] = Array.from({ length: suite.runs }, (_, index) => ({
    kind: 'case',
    async run(request) {
      const result = await (suite.run ?? runOnce)({
        ...request,
        probe: suite.cases[index % suite.cases.length]!,
      });
      results.push(result);
      const verdict = result.passed ? 'pass' : `FAIL ${result.failures.join(' ')}`;
      suite.progress?.(`${result.provider} ${result.case} ${verdict}`);
      return { ...result, answered: result.answer !== '' };
    },
  }));
  const changed: Job[] = Array.from({ length: suite.offerRuns }, (_, index) => ({
    kind: 'offer',
    async run(request) {
      const result = await (suite.offer ?? runOffer)({
        ...request,
        language: index % 2 ? 'en' : 'de',
      });
      offers.push(result);
      suite.progress?.(`${result.provider} offer-${result.language} ${result.called}`);
      return { ...result, answered: result.turns.some(({ answer }) => answer !== '') };
    },
  }));
  return [
    ...scored,
    ...changed,
    ...answerJobs(suite, firstAnswers),
    ...disturbedJobs(suite, disturbed),
  ];
}

function disturbedJobs(suite: Suite, results: DisturbedResult[]): Job[] {
  const { disturbed } = suite;
  if (!disturbed) return [];
  return disturbances.flatMap((flow) =>
    Array.from({ length: disturbed[flow] }, (_, index): Job => ({
      kind: 'disturbed',
      async run(request) {
        const language = disturbed.language ?? (index % 2 ? 'en' : 'de');
        const result = await (disturbed.run ?? runDisturbed)[flow]({
          ...request,
          connect: disturbed.connect,
          media: true,
          language,
          folder: disturbed.folder,
          name: [request.provider, flow, language, index + 1].join('-'),
          transcribe: disturbed.transcribe,
        });
        results.push(result);
        const verdict = result.hit === null ? 'NOT CHECKED' : result.hit ? 'pass' : 'FAIL';
        const why = result.failures.length ? ` ${result.failures.join(' ')}` : '';
        suite.progress?.(`${result.provider} ${flow}-${language} ${verdict}${why}`);
        return { ...result, answered: Boolean(result.heard?.before) };
      },
    })),
  );
}

function answerJobs(suite: Suite, results: FirstAnswerResult[]): Job[] {
  const { firstAnswer } = suite;
  const voices = firstAnswer?.voices ?? [undefined];
  return Array.from({ length: (firstAnswer?.runs ?? 0) * voices.length }, (_, index) => ({
    kind: 'first-answer',
    async run(request) {
      const language = firstAnswer!.language ?? (index % 2 ? 'en' : 'de');
      const voice = voices[index % voices.length];
      const result = await (firstAnswer!.run ?? runFirstAnswer)({
        ...request,
        connect: firstAnswer!.connect,
        media: true,
        language,
        folder: firstAnswer!.folder,
        ...(voice && { voice }),
        name: [request.provider, language, request.input, voice, index + 1]
          .filter(Boolean)
          .join('-'),
        transcribe: firstAnswer!.transcribe,
      });
      results.push(result);
      const complete = result.answer?.complete;
      const verdict = complete ? 'complete' : complete === false ? 'NOT COMPLETE' : 'NOT CHECKED';
      const spoken = voice ? ` ${voice}` : '';
      suite.progress?.(`${result.provider} first-answer-${language}${spoken} ${verdict}`);
      return { ...result, answered: Boolean(result.answer?.said) };
    },
  }));
}

export async function runSuite(suite: Suite) {
  const missing = missingKeys(suite);
  if (missing.length) throw new Error(`Not set in the environment: ${missing.join(', ')}`);
  const budget = new ProbeBudget(suite.maxUsd);
  const results: RunResult[] = [];
  const offers: OfferResult[] = [];
  const firstAnswers: FirstAnswerResult[] = [];
  const disturbed: DisturbedResult[] = [];
  let aborted: 'cost_limit' | 'repeated_errors' | undefined;
  for (const provider of suite.providers) {
    if (aborted === 'cost_limit') break;
    const { key, reserveUsd, offerReserveUsd } = probeProviders[provider];
    let failing = 0;
    for (const job of jobs(suite, results, offers, firstAnswers, disturbed)) {
      const floor = job.kind === 'offer' ? offerReserveUsd : reserveUsd;
      // Each kind keeps its own dearest run.
      const spender = job.kind === 'case' ? provider : `${provider} ${job.kind}`;
      const reserved = budget.reserve(spender, suite.replacement ? 0 : floor);
      if (reserved === undefined) {
        aborted = 'cost_limit';
        break;
      }
      const spent = await job
        .run({
          provider,
          secret: () => suite.keys.get(key),
          connect: suite.connect,
          timing: suite.timing,
          input: suite.input,
          recording: suite.recording,
          // The adapter ends a call that would pass what is left of the limit.
          maxCostUsd: budget.limitUsd - budget.spentUsd,
          ...(suite.replacement ? { replacement: suite.replacement } : {}),
          ...(suite.model ? { model: suite.model } : {}),
        })
        .catch((error: unknown) => {
          // What a failed run cost is unknown, so it counts in full.
          budget.charge(spender, { knownUsd: 0 }, reserved);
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
