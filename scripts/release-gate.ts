/**
 * May this state go out as a version? Every live provider of the product needs a passed result for
 * every probed core flow, made with the model of a new setup on the current checksum of that
 * provider and flow. An exception counts only for its one version. Reads files only, so it costs
 * nothing.
 *
 *   bun scripts/release-gate.ts            exits 1 and names what is missing
 *   bun scripts/release-gate.ts --notice   only reports it, as a warning of a pull request check
 */
import { readFileSync } from 'node:fs';
import { liveAdapterDefinitions } from '@ovh/live';
import { coreFlows, coreSlots, type Slot } from '../tests/live/tool-choice/flows';
import { newSetup } from '../tests/live/tool-choice/new-setup';
import type { ProviderId } from '../tests/live/tool-choice/providers';
import { changedParts, checksum, type Checksum } from './release-checksum';
import { needed, readResults, resultsFolder, type ProviderResults } from './release-results';

/** The offline test adapter is no speech provider. */
export const liveProviders = () =>
  liveAdapterDefinitions()
    .map(({ descriptor }) => descriptor.id)
    .filter((id) => id !== 'fake');

type State = 'passed' | 'excepted' | 'blocked';
interface Verdict {
  state: State;
  reason: string;
  /** The hits of a complete and current result, which alone count in the total of its flow. */
  measured?: { runs: number; hits: number };
}
const blocked = (reason: string): Verdict => ({ state: 'blocked', reason });

type Current = (provider: string, flow: string) => Checksum;
/** The state that a release would be made from. */
interface Release {
  checksum: Current;
  version: string;
}

function judge(
  slot: Slot,
  file: ProviderResults,
  { checksum: current, version }: Release,
): Verdict {
  const exception = file.exceptions.find(
    (entry) =>
      entry.version === version &&
      entry.case === slot.case &&
      (entry.input ?? slot.input) === slot.input,
  );
  if (exception)
    return { state: 'excepted', reason: `EXCEPTION, not counted as passed: ${exception.reason}` };
  const result = file.results.find(
    (entry) => entry.case === slot.case && entry.input === slot.input,
  );
  if (!result) return blocked('not checked, no result');
  const { model } = newSetup(file.provider);
  if (result.model !== model)
    return blocked(`made with ${result.model}, not the default model ${model}`);
  const changed = changedParts(result.checksum, current(file.provider, slot.flow));
  if (changed.length)
    return blocked(`stale, changed since the run of ${result.date}: ${changed.join(', ')}`);
  if (result.runs < slot.runs)
    return blocked(`not checked, only ${result.runs} of ${slot.runs} runs`);
  const measured = { runs: result.runs, hits: result.hits };
  const hits = needed(result.runs, slot);
  if (result.hits < hits) {
    const reason = `failed this case, ${result.hits} of ${result.runs} runs hit, ${hits} needed`;
    return { ...blocked(reason), measured };
  }
  return { state: 'passed', reason: 'passed', measured };
}

/**
 * The flows that miss their total over all cases and inputs. An excepted case does not count, and
 * a flow with a missing or old result is not summed, since that case blocks by itself.
 */
function missedTotals(judged: { slot: Slot; verdict: Verdict }[]): string[] {
  return coreFlows.flatMap(({ id, probe }) => {
    const counted = judged.filter(
      ({ slot, verdict }) => slot.flow === id && verdict.state !== 'excepted',
    );
    if (!probe || !counted.length || counted.some(({ verdict }) => !verdict.measured)) return [];
    const sum = (key: 'runs' | 'hits') =>
      counted.reduce((all, { verdict }) => all + verdict.measured![key], 0);
    const [runs, hits] = [sum('runs'), sum('hits')];
    const wanted = needed(runs, probe.total);
    return hits < wanted
      ? [
          `  ${id}, all cases and inputs: failed the flow, ${hits} of ${runs} runs hit, ` +
            `${wanted} needed`,
        ]
      : [];
  });
}

function expired({ exceptions }: ProviderResults, version: string): string[] {
  return exceptions
    .filter((entry) => entry.version !== version)
    .map(
      ({ case: name, input, version: was }) =>
        `  ${name} ${input ?? 'spoken and typed'}: EXPIRED exception, accepted for ${was} only`,
    );
}

function providerReport(provider: string, slots: Slot[], file: ProviderResults, now: Release) {
  if (!file.results.length && !file.exceptions.length)
    return {
      blocked: true,
      lines: [`${provider}: NOT CHECKED, no result recorded for any of ${slots.length} checks`],
    };
  const judged = slots.map((slot) => ({ slot, verdict: judge(slot, file, now) }));
  const count = (state: State) => judged.filter(({ verdict }) => verdict.state === state).length;
  const totals = missedTotals(judged);
  const cost = file.results.reduce((sum, result) => sum + result.costUsd, 0);
  const excepted = count('excepted');
  return {
    blocked: judged.some(({ verdict }) => verdict.state === 'blocked') || totals.length > 0,
    lines: [
      `${provider}: ${count('passed')} of ${slots.length} checks passed` +
        `${excepted ? `, ${excepted} excepted` : ''}, recorded cost ${cost.toFixed(2)} USD`,
      ...judged
        .filter(({ verdict }) => verdict.state !== 'passed')
        .map(({ slot, verdict }) => `  ${slot.case} ${slot.input}: ${verdict.reason}`),
      ...totals,
      ...expired(file, now.version),
    ],
  };
}

export interface Gate {
  providers?: string[];
  folder?: string;
  checksum?: Current;
  version?: string;
}

/** Read once for each provider and flow, however many slots they have. */
function currentChecksums(): Current {
  const read = new Map<string, Checksum>();
  return (provider, flow) => {
    const key = `${provider}/${flow}`;
    const known = read.get(key) ?? checksum(provider as ProviderId, flow);
    read.set(key, known);
    return known;
  };
}

const packageVersion = () =>
  (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

export function gate({
  providers = liveProviders(),
  folder = resultsFolder,
  checksum: current = currentChecksums(),
  version = packageVersion(),
}: Gate = {}) {
  const slots = coreSlots();
  const reports = providers.map((provider) => ({
    provider,
    ...providerReport(provider, slots, readResults(provider, folder), {
      checksum: current,
      version,
    }),
  }));
  const open = reports.filter(({ blocked }) => blocked).map(({ provider }) => provider);
  const planned = coreFlows.filter(({ probe }) => !probe).map(({ title }) => title);
  return {
    open,
    lines: [
      'Core flows with live models',
      ...reports.flatMap(({ lines }) => lines),
      ...(planned.length
        ? [`No probe yet, so not checked for any provider: ${planned.join('; ')}.`]
        : []),
      open.length
        ? `A release is blocked for: ${open.join(', ')}. See docs/release-live-check.md.`
        : 'Every probed core flow passed or is excepted for every provider.',
    ],
  };
}

if (import.meta.main) {
  const { open, lines } = gate();
  console.log(lines.join('\n'));
  const notice = process.argv.includes('--notice');
  if (notice && open.length)
    console.log(
      `::warning title=Release check::The core flows are not proven for ${open.join(', ')}. ` +
        'A release would stop here.',
    );
  process.exit(!notice && open.length ? 1 : 0);
}
