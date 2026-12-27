/**
 * The release check of one provider: it measures what the release gate still misses for this
 * state, and saves every run at once. Runs only add to a state, so a failed one is never replaced
 * and a failed flow is not started again until its code changes.
 */
import type { Stamp, SlotResult, ProviderResults, State } from '../../../scripts/release-results';
import {
  dropOutdated,
  readResults,
  standing,
  writeResults,
} from '../../../scripts/release-results';
import { nextSlot } from '../../../scripts/release-rule';
import { ProbeBudget } from './budget';
import { probeCases } from './cases';
import type { DisturbedResult } from './disturbed';
import type { FirstAnswerResult } from './first-answer';
import { flowRuns, type FlowRun, type Slot } from './flows';
import { newSetup } from './new-setup';
import type { OfferResult } from './offer';
import type { ProviderId } from './providers';
import type { RunResult } from './run';
import {
  answerJob,
  callRequest,
  caseJob,
  disturbedJob,
  missingKeys,
  offerJob,
  runCost,
  type Job,
  type Suite,
} from './suite';

export interface Release {
  provider: ProviderId;
  /** The version that the runs are for, and whose exceptions count. */
  target: string;
  folder?: string;
  stamp: Stamp;
  /** The runners and ports of the runs. Its counts and cases play no part. */
  suite: Suite;
}

interface Made {
  results: RunResult[];
  offers: OfferResult[];
  firstAnswers: FirstAnswerResult[];
  disturbed: DisturbedResult[];
}

const none = (): Made => ({ results: [], offers: [], firstAnswers: [], disturbed: [] });

function slotJob(suite: Suite, slot: Slot, number: number, made: Made): Job {
  const language = slot.case.endsWith('-en') ? 'en' : 'de';
  if (slot.flow === 'offer') return offerJob(suite, language, made.offers);
  if (slot.flow === 'first-answer')
    return answerJob(suite, language, undefined, number, made.firstAnswers);
  if (slot.flow === 'interrupt' || slot.flow === 'reconnect')
    return disturbedJob(suite, slot.flow, language, number, made.disturbed);
  return caseJob(
    suite,
    probeCases.find(({ id }) => id === slot.case)!,
    made.results,
  );
}

/** The entry that a run of `slot` adds to, made before the first one. */
function entryOf(
  file: ProviderResults,
  slot: Slot,
  state: State,
  { stamp, target }: Release,
  known: SlotResult | undefined,
): SlotResult {
  if (known) return known;
  const entry: SlotResult = {
    flow: slot.flow,
    case: slot.case,
    input: slot.input,
    model: state.model,
    version: target,
    date: stamp.date,
    commit: stamp.commit,
    checksum: state.checksum(slot.flow),
    runs: 0,
    hits: 0,
    unknown: 0,
    costUsd: 0,
    costComplete: true,
  };
  file.results.push(entry);
  return entry;
}

function count(entry: SlotResult, run: FlowRun): void {
  entry.unknown--;
  entry.runs++;
  entry.hits += Number(run.hit);
  entry.costUsd = Number((entry.costUsd + run.costUsd).toFixed(4));
  entry.costComplete &&= run.costComplete;
}

/** Errors in a row after which the check is given up, so a broken setup costs little. */
const giveUpAfter = 3;

export async function runRelease(release: Release) {
  const { provider, suite, folder } = release;
  const missing = missingKeys(suite);
  if (missing.length) throw new Error(`Not set in the environment: ${missing.join(', ')}`);
  const budget = new ProbeBudget(suite.maxUsd, suite.book);
  const state: State = {
    model: newSetup(provider).model,
    checksum: (flow) => release.stamp.checksums[`${provider}/${flow}`]!,
  };
  const file = readResults(provider, folder);
  dropOutdated(file, state);
  const all = none();
  let aborted: 'cost_limit' | 'repeated_errors' | undefined;
  let failing = 0;
  for (;;) {
    const flows = standing(file, state, release.target);
    const slot = nextSlot(flows);
    if (!slot) break;
    const known = flows.flatMap((flow) => flow.slots).find((entry) => entry.slot === slot);
    const made = none();
    const tried = (known?.tally.runs ?? 0) + (known?.tally.unknown ?? 0);
    const job = slotJob(suite, slot, tried + 1, made);
    const { floorUsd, capUsd, extraUsd } = runCost(provider, job.kind);
    const spender = `${provider} ${job.kind}`;
    const reserved = budget.reserve(spender, floorUsd, capUsd + extraUsd);
    if (reserved === undefined) {
      aborted = 'cost_limit';
      break;
    }
    // Saved as unknown before the call, so whatever breaks off stays counted.
    const entry = entryOf(file, slot, state, release, known?.result);
    entry.unknown++;
    writeResults(file, folder);
    const most = Math.min(capUsd, budget.limitUsd - budget.spentUsd);
    const spent = await job
      .run({ ...callRequest(suite, provider, most), input: slot.input })
      .catch((error: unknown) => {
        budget.lose(reserved);
        suite.progress?.(error instanceof Error ? error.message : String(error));
        return undefined;
      });
    if (spent) budget.charge(spender, spent, reserved);
    const broken = !spent || (spent.errors.length > 0 && !spent.answered);
    const [run] = flowRuns(made.results, made.offers, made.firstAnswers, made.disturbed);
    if (run && !broken) {
      count(entry, run);
      writeResults(file, folder);
    }
    for (const key of Object.keys(all) as (keyof Made)[]) all[key].push(...(made[key] as never[]));
    failing = broken ? failing + 1 : 0;
    if (failing >= giveUpAfter) {
      aborted = 'repeated_errors';
      break;
    }
  }
  writeResults(file, folder);
  return { chargedUsd: budget.spentUsd, ...(aborted ? { aborted } : {}), ...all };
}
