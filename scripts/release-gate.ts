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
import { coreFlows, coreSlots } from '../tests/live/tool-choice/flows';
import { newSetup } from '../tests/live/tool-choice/new-setup';
import type { ProviderId } from '../tests/live/tool-choice/providers';
import { changedParts, checksum, type Checksum } from './release-checksum';
import {
  failures,
  readResults,
  resultsFolder,
  standing,
  type FlowStanding,
  type ProviderResults,
  type SlotStanding,
  type State,
} from './release-results';
import { misses, unknownLimit } from './release-rule';

/** The offline test adapter is no speech provider. */
export const liveProviders = () =>
  liveAdapterDefinitions()
    .map(({ descriptor }) => descriptor.id)
    .filter((id) => id !== 'fake');

type Current = (provider: string, flow: string) => Checksum;
/** The state that a release would be made from. */
interface Release {
  checksum: Current;
  version: string;
}

/** Why a case and input has no result that counts. */
function unchecked(
  { slot, tally, result }: SlotStanding,
  wanted: number,
  file: ProviderResults,
  state: State,
): string {
  if (tally.unknown >= unknownLimit)
    return `not checked, ${tally.unknown} attempts told no outcome`;
  if (result) return `not checked, only ${tally.runs} of ${wanted} runs`;
  // The file is sorted by date within a case and input, so the last one is the newest.
  const older = file.results
    .filter((entry) => entry.case === slot.case && entry.input === slot.input)
    .at(-1);
  if (!older) return 'not checked, no result';
  if (older.model !== state.model)
    return `made with ${older.model}, not the default model ${state.model}`;
  const changed = changedParts(older.checksum, state.checksum(slot.flow));
  return `stale, changed since the run of ${older.date}: ${changed.join(', ')}`;
}

/** The lines of one flow and how many of its cases and inputs passed. */
function judge(flow: FlowStanding, file: ProviderResults, state: State) {
  const lines = flow.excepted.map(
    ({ slot, reason }) =>
      `  ${slot.case} ${slot.input}: EXCEPTION, not counted as passed: ${reason}`,
  );
  let passed = 0;
  for (const entry of flow.slots) {
    const { slot, tally } = entry;
    const wanted = flow.state === 'second' ? slot.runs : slot.first;
    const name = `  ${slot.case} ${slot.input}`;
    if (flow.state === 'failed' && misses(tally))
      lines.push(`${name}: failed, ${tally.hits} of ${tally.runs} runs hit`);
    else if (tally.runs < wanted) lines.push(`${name}: ${unchecked(entry, wanted, file, state)}`);
    else passed++;
  }
  if (flow.state === 'failed') {
    const sum = (key: 'runs' | 'hits') =>
      flow.slots.reduce((all, { tally }) => all + tally[key], 0);
    lines.push(
      `  ${flow.flow}, all cases and inputs: FAILED the flow, ` +
        `${sum('hits')} of ${sum('runs')} runs hit`,
    );
  }
  return { lines, passed, blocked: flow.state !== 'passed' };
}

/** A failure of this version stays in sight after the code changed. */
const earlier = (file: ProviderResults, state: State, version: string) =>
  failures(file, state)
    .filter((results) => results.some((result) => result.version === version))
    .map((results) => {
      const sum = (key: 'runs' | 'hits') => results.reduce((all, result) => all + result[key], 0);
      const { flow, commit, date } = results[0]!;
      return (
        `  ${flow}: failed before on ${commit.slice(0, 8)} (${date}), ` +
        `${sum('hits')} of ${sum('runs')} runs hit, the code changed since`
      );
    });

function expired({ exceptions }: ProviderResults, version: string): string[] {
  return exceptions
    .filter((entry) => entry.version !== version)
    .map(
      ({ case: name, input, version: was }) =>
        `  ${name} ${input ?? 'spoken and typed'}: EXPIRED exception, accepted for ${was} only`,
    );
}

function providerReport(provider: string, file: ProviderResults, now: Release) {
  const slots = coreSlots().length;
  if (!file.results.length && !file.exceptions.length)
    return {
      blocked: true,
      lines: [`${provider}: NOT CHECKED, no result recorded for any of ${slots} checks`],
    };
  const state: State = {
    model: newSetup(file.provider).model,
    checksum: (flow) => now.checksum(file.provider, flow),
  };
  const flows = standing(file, state, now.version).map((flow) => judge(flow, file, state));
  const passed = flows.reduce((sum, flow) => sum + flow.passed, 0);
  const excepted = standing(file, state, now.version).flatMap((flow) => flow.excepted).length;
  const cost = file.results.reduce((sum, result) => sum + result.costUsd, 0);
  return {
    blocked: flows.some((flow) => flow.blocked),
    lines: [
      `${provider}: ${passed} of ${slots} checks passed` +
        `${excepted ? `, ${excepted} excepted` : ''}, recorded cost ${cost.toFixed(2)} USD`,
      ...flows.flatMap((flow) => flow.lines),
      ...earlier(file, state, now.version),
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
  const reports = providers.map((provider) => ({
    provider,
    ...providerReport(provider, readResults(provider, folder), { checksum: current, version }),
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
