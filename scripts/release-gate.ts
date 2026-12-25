/**
 * May this state go out as a version? Every live provider of the product needs a passed result for
 * every probed core flow, made on the current checksum. Reads files only, so it costs nothing.
 *
 *   bun scripts/release-gate.ts            exits 1 and names what is missing
 *   bun scripts/release-gate.ts --notice   only reports it, as a warning of a pull request check
 */
import { liveAdapterDefinitions } from '@ovh/live';
import { coreFlows, coreSlots, type Slot } from '../tests/live/tool-choice/flows';
import { changedParts, checksum, type Checksum } from './release-checksum';
import { needed, readResults, resultsFolder, type ProviderResults } from './release-results';

/** The offline test adapter is no speech provider. */
export const liveProviders = () =>
  liveAdapterDefinitions()
    .map(({ descriptor }) => descriptor.id as string)
    .filter((id) => id !== 'fake');

type State = 'passed' | 'excepted' | 'blocked';
function judge(slot: Slot, file: ProviderResults, current: Checksum): [State, string] {
  const exception = file.exceptions.find(
    (entry) => entry.case === slot.case && (entry.input ?? slot.input) === slot.input,
  );
  if (exception) return ['excepted', `EXCEPTION, not counted as passed: ${exception.reason}`];
  const result = file.results.find(
    (entry) => entry.case === slot.case && entry.input === slot.input,
  );
  if (!result) return ['blocked', 'not checked, no result'];
  const changed = changedParts(result.checksum, current);
  if (changed.length)
    return ['blocked', `stale, changed since the run of ${result.date}: ${changed.join(', ')}`];
  if (result.runs < slot.runs)
    return ['blocked', `not checked, only ${result.runs} of ${slot.runs} runs`];
  const hits = needed(result.runs, slot);
  if (result.hits < hits)
    return ['blocked', `failed, ${result.hits} of ${result.runs} runs hit, ${hits} needed`];
  return ['passed', 'passed'];
}

function providerReport(provider: string, slots: Slot[], file: ProviderResults, now: Checksum) {
  if (!file.results.length && !file.exceptions.length)
    return {
      blocked: true,
      lines: [`${provider}: NOT CHECKED, no result recorded for any of ${slots.length} checks`],
    };
  const judged = slots.map((slot) => ({ slot, verdict: judge(slot, file, now) }));
  const count = (state: State) => judged.filter(({ verdict }) => verdict[0] === state).length;
  const cost = file.results.reduce((sum, result) => sum + result.costUsd, 0);
  const excepted = count('excepted');
  return {
    blocked: count('blocked') > 0,
    lines: [
      `${provider}: ${count('passed')} of ${slots.length} checks passed` +
        `${excepted ? `, ${excepted} excepted` : ''}, recorded cost ${cost.toFixed(2)} USD`,
      ...judged
        .filter(({ verdict }) => verdict[0] !== 'passed')
        .map(({ slot, verdict }) => `  ${slot.case} ${slot.input}: ${verdict[1]}`),
    ],
  };
}

export interface Gate {
  providers?: string[];
  folder?: string;
  checksum?: Checksum;
}

export function gate({
  providers = liveProviders(),
  folder = resultsFolder,
  checksum: current = checksum(),
}: Gate = {}) {
  const slots = coreSlots();
  const reports = providers.map((provider) => ({
    provider,
    ...providerReport(provider, slots, readResults(provider, folder), current),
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
