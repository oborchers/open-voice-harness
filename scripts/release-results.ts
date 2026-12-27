/**
 * The live results of each provider, one file in the repository. It holds counts and costs, never
 * a transcript, an answer or a key.
 */
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreSlots, releaseQuietMs, type FlowRun } from '../tests/live/tool-choice/flows';
import { newSetup } from '../tests/live/tool-choice/new-setup';
import { inputModes, type InputMode } from '../tests/live/tool-choice/speech';
import { withoutGitEnvironment } from './environment';
import type { Checksum } from './release-checksum';

export const resultsFolder = 'tests/live/results';

interface Made {
  date: string;
  commit: string;
}

/** When and on what a probe ran. It goes into its report, so merging later cannot restamp it. */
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
  runs: number;
  hits: number;
  /** The hits that these runs need. */
  threshold: number;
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

export const needed = (runs: number, slot: { runs: number; minHits: number }) =>
  Math.ceil((runs * slot.minHits) / slot.runs);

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

/** What a probe writes into its report and what \`record\` reads from it. */
export interface Report {
  stamp: Stamp;
  replacement: string | null;
  /** The silence that ended a turn. Reports without it were made with the release wait. */
  quietMs?: number;
  runs: FlowRun[];
}

function slotResult(runs: (FlowRun & Stamp)[]): SlotResult | undefined {
  const first = runs[0]!;
  const slot = coreSlots().find(
    (entry) => entry.case === first.case && entry.input === first.input,
  );
  if (!slot) return undefined;
  const sum = (value: (run: FlowRun) => number) => runs.reduce((all, run) => all + value(run), 0);
  return {
    flow: slot.flow,
    case: slot.case,
    input: slot.input,
    model: first.model,
    date: first.date,
    commit: first.commit,
    checksum: first.checksums[`${first.provider}/${slot.flow}`]!,
    runs: runs.length,
    hits: sum((run) => Number(run.hit)),
    threshold: needed(runs.length, slot),
    costUsd: Number(sum((run) => run.costUsd).toFixed(4)),
    costComplete: runs.every((run) => run.costComplete),
  };
}

/**
 * Writes the runs of one or more reports, as of parallel processes. Runs of the same case add up.
 * A case that the reports hold replaces what the file held, and every other one stays.
 */
export function record(reports: Report[], folder = resultsFolder): string[] {
  if (reports.some(({ replacement }) => replacement !== null))
    throw new Error('Runs against a replacement are no live result');
  if (reports.some(({ quietMs = releaseQuietMs }) => quietMs !== releaseQuietMs))
    throw new Error('A report of runs that waited another time is no live result');
  if (reports.some(({ stamp }) => !stamp?.checksums))
    throw new Error('A report without a checksum cannot be recorded');
  if (reports.some(({ stamp }) => stamp.clean !== true))
    throw new Error('Runs of a checkout with uncommitted changes are no live result');
  if (new Set(reports.map(({ stamp }) => JSON.stringify(stamp.checksums))).size > 1)
    throw new Error('The reports were made on different states of the code');
  const runs = reports.flatMap(({ stamp, runs }) => runs.map((run) => ({ ...run, ...stamp })));
  // A comparison would replace the results of the default model.
  const other = runs.find((run) => run.model !== newSetup(run.provider).model);
  if (other)
    throw new Error(`Runs with ${other.model}, not the default model, are no release result`);
  const written: string[] = [];
  for (const provider of new Set(runs.map((run) => run.provider))) {
    const groups = new Map<string, typeof runs>();
    for (const run of runs.filter((entry) => entry.provider === provider)) {
      const key = `${run.case} ${run.input}`;
      groups.set(key, [...(groups.get(key) ?? []), run]);
    }
    const results = [...groups.values()].flatMap((group) => slotResult(group) ?? []);
    const file = readResults(provider, folder);
    const replaced = new Set(results.map((result) => `${result.case} ${result.input}`));
    file.results = [
      ...file.results.filter((result) => !replaced.has(`${result.case} ${result.input}`)),
      ...results,
    ].sort((a, b) => `${a.case} ${a.input}`.localeCompare(`${b.case} ${b.input}`, 'en'));
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${provider}.json`);
    writeFileSync(path, JSON.stringify(file, null, 2) + '\n');
    written.push(path);
  }
  return written;
}
