/** All runs of one invocation, under one cost limit. */
import { ProbeBudget } from './budget';
import type { ProbeCase } from './cases';
import type { Connect } from './client';
import type { Keys } from './keys';
import { runOffer, type OfferResult } from './offer';
import { probeProviders, type ProviderId } from './providers';
import type { Behaviour } from './replacement';
import { summarize, summarizeOffers } from './report';
import { runOnce, type RunResult } from './run';
import type { CallRequest, Timing } from './session';
import type { InputMode } from './speech';

export interface Suite {
  providers: ProviderId[];
  cases: ProbeCase[];
  /** Runs per provider, spread over the cases in turn. */
  runs: number;
  /** Runs of the offer change per provider, alternating between the languages. */
  offerRuns: number;
  maxUsd: number;
  keys: Keys;
  connect: Connect;
  timing: Timing;
  input: InputMode;
  recording: CallRequest['recording'];
  replacement?: Behaviour;
  run?: typeof runOnce;
  offer?: typeof runOffer;
  progress?(line: string): void;
}

/** Errors in a row after which a provider is given up, so a broken setup costs little. */
const giveUpAfter = 3;

function missingKeys({ providers, keys, replacement }: Suite): string[] {
  if (replacement) return [];
  return providers.map((id) => probeProviders[id].key).filter((name) => !keys.get(name));
}

interface Spent {
  knownUsd: number;
  costComplete: boolean;
  errors: string[];
}
interface Job {
  offer: boolean;
  run(request: CallRequest): Promise<Spent & { answered: boolean }>;
}

/** The scored runs first, so a tight limit costs the experiment and not the verdict. */
function jobs(suite: Suite, results: RunResult[], offers: OfferResult[]): Job[] {
  const scored: Job[] = Array.from({ length: suite.runs }, (_, index) => ({
    offer: false,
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
    offer: true,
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
  return [...scored, ...changed];
}

export async function runSuite(suite: Suite) {
  const missing = missingKeys(suite);
  if (missing.length) throw new Error(`Not set in the environment: ${missing.join(', ')}`);
  const budget = new ProbeBudget(suite.maxUsd);
  const results: RunResult[] = [];
  const offers: OfferResult[] = [];
  let aborted: 'cost_limit' | 'repeated_errors' | undefined;
  for (const provider of suite.providers) {
    if (aborted === 'cost_limit') break;
    const { key, reserveUsd, offerReserveUsd } = probeProviders[provider];
    let failing = 0;
    for (const job of jobs(suite, results, offers)) {
      const floor = job.offer ? offerReserveUsd : reserveUsd;
      // Each kind keeps its own dearest run.
      const spender = job.offer ? `${provider} offer` : provider;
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
        })
        .catch((error: unknown) => {
          // What a failed run cost is unknown, so it counts in full.
          budget.charge(spender, 0, false, reserved);
          throw error;
        });
      budget.charge(spender, spent.knownUsd, spent.costComplete, reserved);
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
  };
}
