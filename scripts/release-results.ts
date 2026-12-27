/**
 * The live results of each provider, one file in the repository. It holds counts and costs, never
 * a transcript, an answer or a key.
 */
import { mkdirSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreFlows, coreSlots, type Slot } from '../tests/live/tool-choice/flows';
import { inputModes, type InputMode } from '../tests/live/tool-choice/speech';
import { withoutGitEnvironment } from './environment';
import { changedParts, type Checksum } from './release-checksum';
import { flowState, type FlowState, type SlotTally, type Total } from './release-rule';

export const resultsFolder = 'tests/live/results';

interface Made {
  date: string;
  commit: string;
}

/** When and on what a probe ran. It is read before the first run. */
export interface Stamp extends Made {
  /** Whether the checkout was the commit, apart from the recorded results. */
  clean: boolean;
  /** By `provider/flow`, see `checksums`. */
  checksums: Record<string, Checksum>;
}

export interface SlotResult extends Made {
  checksum: Checksum;
  flow: string;
  case: string;
  input: InputMode;
  model: string;
  /** The version of `package.json` that the runs were made for. */
  version: string;
  runs: number;
  hits: number;
  /** Attempts that never told their outcome. One that is running counts here. */
  unknown: number;
  costUsd: number;
  costComplete: boolean;
}

/** A case that a release may go out without, written by hand with its reason. */
export interface Exception {
  case: string;
  /** Spoken and typed when left out. */
  input?: InputMode;
  /** The one version of `package.json` that may go out with it. */
  version: string;
  reason: string;
}

export interface ProviderResults {
  provider: string;
  exceptions: Exception[];
  results: SlotResult[];
}

/**
 * Whether `root` holds exactly its commit. The recorded results do not count, so that one
 * recording does not stop the next one.
 */
export function cleanTree(root = '.'): boolean {
  const status = Bun.spawnSync(
    [
      'git',
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--',
      '.',
      `:(exclude)${resultsFolder}`,
    ],
    { cwd: root, env: withoutGitEnvironment() },
  );
  if (status.exitCode !== 0) throw new Error('Cannot read the state of this checkout');
  return !status.stdout.toString().trim();
}

function checkExceptions(path: string, exceptions: Exception[]): void {
  const cases = new Set(coreSlots().map((slot) => slot.case));
  for (const { case: name, input, version, reason } of exceptions) {
    if (!cases.has(name)) throw new Error(`${path}: exception for unknown case ${name}`);
    if (input !== undefined && !inputModes.includes(input))
      throw new Error(`${path}: exception for unknown input ${String(input)}`);
    if (typeof reason !== 'string' || !reason.trim())
      throw new Error(`${path}: the exception for ${name} needs a reason`);
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))
      throw new Error(`${path}: the exception for ${name} needs the version that it is for`);
  }
}

export function readResults(provider: string, folder = resultsFolder): ProviderResults {
  const path = join(folder, `${provider}.json`);
  if (!existsSync(path)) return { provider, exceptions: [], results: [] };
  const file = JSON.parse(readFileSync(path, 'utf8')) as Partial<ProviderResults>;
  const exceptions = file.exceptions ?? [];
  checkExceptions(path, exceptions);
  return { provider, exceptions, results: file.results ?? [] };
}

/** Written beside and renamed, so a crash leaves the file of the run before. */
export function writeResults(file: ProviderResults, folder = resultsFolder): void {
  const key = (result: SlotResult) => `${result.case} ${result.input} ${result.date}`;
  file.results.sort((a, b) => key(a).localeCompare(key(b), 'en'));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${file.provider}.json`);
  writeFileSync(`${path}.next`, JSON.stringify(file, null, 2) + '\n');
  renameSync(`${path}.next`, path);
}

/** The code and the model that a result has to be made with to count. */
export interface State {
  model: string;
  checksum(flow: string): Checksum;
}

export const isCurrent = (result: SlotResult, state: State) =>
  result.model === state.model &&
  !changedParts(result.checksum, state.checksum(result.flow)).length;

export interface SlotStanding extends SlotTally<Slot> {
  /** The result of the current state, if any run of it was started. */
  result?: SlotResult;
}

export interface FlowStanding {
  flow: string;
  total: Total;
  state: FlowState;
  slots: SlotStanding[];
  excepted: { slot: Slot; reason: string }[];
}

const tallyOf = (result: SlotResult | undefined) => ({
  runs: result?.runs ?? 0,
  hits: result?.hits ?? 0,
  unknown: result?.unknown ?? 0,
});

const sameSlot = (slot: Slot) => (result: SlotResult) =>
  result.case === slot.case && result.input === slot.input;

/** Where each probed flow of a provider stands, on `state` and for `version`. */
export function standing(file: ProviderResults, state: State, version: string): FlowStanding[] {
  const all = coreSlots();
  return coreFlows.flatMap(({ id, probe }) => {
    if (!probe) return [];
    const slots: SlotStanding[] = [];
    const excepted: FlowStanding['excepted'] = [];
    for (const slot of all.filter((entry) => entry.flow === id)) {
      const exception = file.exceptions.find(
        (entry) =>
          entry.version === version &&
          entry.case === slot.case &&
          (entry.input ?? slot.input) === slot.input,
      );
      if (exception) {
        excepted.push({ slot, reason: exception.reason });
        continue;
      }
      const result = file.results.find((entry) => sameSlot(slot)(entry) && isCurrent(entry, state));
      slots.push({ slot, tally: tallyOf(result), ...(result && { result }) });
    }
    const flow = { total: probe.total, slots };
    return [{ flow: id, ...flow, state: flowState(flow), excepted }];
  });
}

/** The results of older states of the code, together by flow and state. */
function older(file: ProviderResults, state: State): SlotResult[][] {
  const groups = new Map<string, SlotResult[]>();
  for (const result of file.results.filter((entry) => !isCurrent(entry, state))) {
    const key = JSON.stringify([result.flow, result.model, result.checksum]);
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  return [...groups.values()];
}

/** The older states that failed their flow. */
export function failures(file: ProviderResults, state: State): SlotResult[][] {
  return older(file, state).filter((results) => {
    const probe = coreFlows.find(({ id }) => id === results[0]!.flow)?.probe;
    if (!probe) return false;
    const slots = coreSlots()
      .filter((slot) => slot.flow === results[0]!.flow)
      .map((slot) => ({ slot, tally: tallyOf(results.find(sameSlot(slot))) }));
    return flowState({ total: probe.total, slots }) === 'failed';
  });
}

/**
 * Drops the results of older states that hold nothing against them. One with a miss or an unknown
 * attempt stays, so that going back to its code brings both back.
 */
export function dropOutdated(file: ProviderResults, state: State): void {
  const kept = new Set(
    older(file, state)
      .filter((results) => results.some(({ runs, hits, unknown }) => hits < runs || unknown > 0))
      .flat(),
  );
  file.results = file.results.filter((result) => isCurrent(result, state) || kept.has(result));
}
