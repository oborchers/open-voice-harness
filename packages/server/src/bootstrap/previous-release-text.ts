// TRANSITION CODE for the update from v0.14.0. Delete this file, previous-release.ts,
// platform/previous-release-files.ts and every use of them after the next release. AGENTS.md
// names the rule.
//
// v0.14.0 and earlier wrote the lines below themselves, and v0.15.0 left them in the file. Only
// these lines change, and every other character stays. A line that only a hand could have
// written is not read any more.
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { removedSavedKeys, removedSetupValues, renamedModels } from '@ovh/live';
import { readText } from '../platform/previous-release-files';
import { tomlLines, type TomlLine } from './previous-release-lines';

/** Which writer a file has, which decides the lines that OVH could have written into it. */
export type OwnFile = 'profile' | 'unlock' | 'saved' | 'workspace';
type Table = { [key: string]: unknown };
/** Deletes a key, writes another one in its place or, without a key, deletes a table. */
interface Change {
  table: string[];
  key?: string;
  to?: { key: string; value: string | boolean };
}

const table = (value: unknown): Table | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Table) : undefined;

const at = (root: unknown, path: string[]) =>
  path.reduce<Table | undefined>((node, key) => table(node?.[key]), table(root));

/** Writes the successor of a model that a release renamed, in the block of its adapter. */
function renamed(root: unknown, adapterPath: (adapter: string) => string[]): Change[] {
  return renamedModels.flatMap(({ adapter, from, to }) => {
    const path = adapterPath(adapter);
    if (at(root, path)?.['model'] !== from) return [];
    return [{ table: path, key: 'model', to: { key: 'model', value: to } }];
  });
}

function summaryChanges(root: unknown, prefix: string[]): Change[] {
  const summary = at(root, [...prefix, 'profile', 'summary']);
  if (summary?.['adapter'] !== 'none') return [];
  const place = { table: [...prefix, 'profile', 'summary'], key: 'adapter' };
  if (summary['enabled'] === undefined) return [{ ...place, to: { key: 'enabled', value: false } }];
  // Next to enabled = true the line stays: the setup wrote no such pair, and without the
  // adapter line summaries would start.
  return summary['enabled'] === false ? [place] : [];
}

/** `ovh setup` wrote these, in every release up to v0.14.0. */
function setupChanges(root: unknown, prefix: string[]): Change[] {
  const block = (adapter: string) => [...prefix, 'profile', 'live', 'adapters', adapter];
  const removed = removedSetupValues.flatMap(({ adapter, values }) =>
    Object.entries(values)
      .filter(([key, value]) => at(root, block(adapter))?.[key] === value)
      .map(([key]) => ({ table: block(adapter), key })),
  );
  return [...summaryChanges(root, prefix), ...removed, ...renamed(root, block)];
}

/** Settings, Agents wrote this table for client delegation. */
function agentChanges(root: unknown, prefix: string[]): Change[] {
  const path = [...prefix, 'profile', 'voice_agent_targets'];
  const targets = at(root, path);
  const written = targets && Object.values(targets).every((value) => typeof value === 'boolean');
  return written ? [{ table: path }] : [];
}

function savedModelChanges(root: unknown, prefix: string[]): Change[] {
  const path = [...prefix, 'live', 'modelRoles'];
  const roles = at(root, path);
  const changes: Change[] = [];
  // A saved "off" stays off. An old title source leaves the default, which is on.
  if (roles?.['titles'] === 'off')
    changes.push({ table: path, key: 'titles', to: { key: 'titles', value: false } });
  else if (typeof roles?.['titles'] === 'string') changes.push({ table: path, key: 'titles' });
  for (const role of ['dispatcher', 'summary'])
    if (roles?.[role] !== undefined) changes.push({ table: [...path, role] });
  return changes;
}

/** Settings, Voice and Settings, Models wrote these, and only OVH writes where they stand. */
function savedChanges(root: unknown, prefix: string[]): Change[] {
  const block = (adapter: string) => [...prefix, 'live', 'adapters', adapter, 'values'];
  const removed = removedSavedKeys.flatMap(({ adapter, keys }) =>
    keys
      .filter((key) => at(root, block(adapter))?.[key] !== undefined)
      .map((key) => ({ table: block(adapter), key })),
  );
  return [...savedModelChanges(root, prefix), ...removed, ...renamed(root, block)];
}

/** An imported working folder keeps copies of all layers and of the saved settings. */
function workspaceChanges(root: unknown): Change[] {
  const layers = ['global', 'unlock', 'project'].flatMap((layer) => [
    ...setupChanges(root, ['layers', layer]),
    ...agentChanges(root, ['layers', layer]),
  ]);
  return [...layers, ...savedChanges(root, ['browser'])];
}

const changesOf: Record<OwnFile, (root: unknown) => Change[]> = {
  profile: (root) => setupChanges(root, []),
  unlock: (root) => agentChanges(root, []),
  saved: (root) => savedChanges(root, []),
  workspace: workspaceChanges,
};

/** An empty table says as much as none, and a removed line can leave either. */
function withoutEmptyTables(value: unknown): unknown {
  const source = table(value);
  if (!source || value instanceof Date) return value;
  const entries = Object.entries(source)
    .map(([key, entry]) => [key, withoutEmptyTables(entry)] as const)
    .filter(([, entry]) => !isDeepStrictEqual(entry, {}));
  return Object.fromEntries(entries);
}

function applied(root: Table, changes: Change[]): unknown {
  const result = structuredClone(root);
  for (const { table: path, key, to } of changes) {
    const parent = at(result, key === undefined ? path.slice(0, -1) : path)!;
    delete parent[key ?? path.at(-1)!];
    if (to) parent[to.key] = to.value;
  }
  return withoutEmptyTables(result);
}

/** The new text of one line, or nothing when the line goes. Its comment stays. */
function rewritten({ text, comment }: TomlLine, line: string | undefined): string {
  const indent = /^[ \t]*/.exec(text)![0];
  const end = /\r?\n$/.exec(text)?.[0] ?? '';
  if (line !== undefined) return indent + line + comment + end;
  return comment ? indent + comment.trimStart() + end : '';
}

/** The line that each change edits. A deleted table takes its header and its keys. */
function edits(lines: TomlLine[], changes: Change[]): Map<number, string | undefined> {
  const found = new Map<number, string | undefined>();
  for (const { table: path, key, to } of changes)
    for (const [index, entry] of lines.entries()) {
      const inTable = isDeepStrictEqual(entry.table, path);
      // A JSON string or boolean is the same value in TOML.
      if (
        inTable &&
        (key === undefined ? entry.key !== undefined || entry.header : entry.key === key)
      )
        found.set(index, to && `${to.key} = ${JSON.stringify(to.value)}`);
    }
  return found;
}

/** The parser confirms that the edit changed exactly what was meant, and nothing beside it. */
function confirms(text: string, expected: unknown): boolean {
  try {
    return isDeepStrictEqual(withoutEmptyTables(parse(text)), expected);
  } catch {
    return false;
  }
}

export interface Updated {
  text: string;
  /** Where the old lines stand, without their values. Empty when nothing has to change. */
  places: string[];
  /** The lines are written in a form that OVH does not write and cannot change safely. */
  stuck: boolean;
}

/** The text of one file of OVH as this release reads it. */
export function updatedText(source: string, kind: OwnFile): Updated {
  const unchanged = { text: source, places: [], stuck: false };
  let root: Table;
  try {
    root = parse(source);
  } catch {
    // The loader reports a file that is no TOML.
    return unchanged;
  }
  const changes = changesOf[kind](root);
  if (!changes.length) return unchanged;
  const lines = tomlLines(source);
  const found = edits(lines, changes);
  const text = lines
    .map((entry, index) => (found.has(index) ? rewritten(entry, found.get(index)) : entry.text))
    .join('');
  const places = [...found.keys()]
    .sort((a, b) => a - b)
    .map((index) => {
      const { table: path, key } = lines[index]!;
      return `line ${index + 1} (${key ?? 'the table'} in [${path.join('.')}])`;
    });
  if (confirms(text, applied(root, changes))) return { text, places, stuck: false };
  const meant = changes.map(
    ({ table: path, key }) => `${key ?? 'the table'} in [${path.join('.')}]`,
  );
  return { text: source, places: places.length ? places : meant, stuck: true };
}

/**
 * One file of OVH as this release reads it. The file itself changes at the next start, see
 * previous-release.ts.
 */
export function readOwnLayer(
  path: string,
  kind: OwnFile,
  warn?: (message: string) => void,
): unknown {
  const source = readText(path);
  if (source === undefined) return;
  const { text, places } = updatedText(source, kind);
  if (places.length)
    warn?.(
      `${path} has lines of v0.14.0. OVH rewrites them at the next start and keeps a copy beside it.`,
    );
  return parse(text);
}
