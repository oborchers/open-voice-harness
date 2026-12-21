import type { ExternalEnvelope } from '@ovh/core/contracts';
import { object } from './protocol';

function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

function normalized(value: string): string {
  return ` ${value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}

/** Give each candidate the shortest distinctive suffix of its parent path. */
export function folderLabels(paths: readonly string[]): string[] {
  const parents = paths.map((path) => pathSegments(path).slice(0, -1));
  return parents.map((parent, index) => {
    for (let count = 1; count <= parent.length; count++) {
      const suffix = parent.slice(-count).join('/');
      const shared = parents.some(
        (other, position) =>
          position !== index &&
          other.slice(-count).join('/').toLowerCase() === suffix.toLowerCase(),
      );
      if (!shared) return suffix;
    }
    return paths[index]!;
  });
}

interface Mention {
  path: string;
  start: number;
  end: number;
}
function mentions(words: string, name: string, path: string): Mention[] {
  const found: Mention[] = [];
  if (!name.trim()) return found;
  for (let start = words.indexOf(name); start >= 0; start = words.indexOf(name, start + 1))
    found.push({ path, start, end: start + name.length });
  return found;
}
function strictlyContains(outer: Mention, inner: Mention): boolean {
  return (
    outer.start <= inner.start &&
    outer.end >= inner.end &&
    (outer.start < inner.start || outer.end > inner.end)
  );
}

export function requestedFolder(reply: string, paths: readonly string[]): string | undefined {
  const words = normalized(reply);
  const segments = paths.map((path) => pathSegments(path).map(normalized));
  const labels = folderLabels(paths).map(normalized);
  const names = paths.map((path, index) => [...segments[index]!, labels[index]!, normalized(path)]);
  const hits = names.flatMap((candidate, index) => {
    const others = names.filter((_, position) => position !== index).flat();
    return candidate
      .filter((name) => !others.includes(name))
      .flatMap((name) => mentions(words, name, paths[index]!));
  });
  // “Alpha two” contains “Alpha” once. A separate mention of “Alpha” still counts.
  const selected = new Set(
    hits
      .filter((hit) => !hits.some((other) => strictlyContains(other, hit)))
      .map(({ path }) => path),
  );
  if (selected.size === 1) return [...selected][0];
  // Repeating a shared directory name still refers to the question, without choosing a path.
  if (selected.size > 1 || segments.some((parts) => words.includes(parts.at(-1)!))) return '';
}

export function folderPreview(envelope: ExternalEnvelope | undefined) {
  if (!envelope || envelope.source !== 'tool:agent_working_folder') return {};
  const parsed = object(JSON.parse(envelope.text) as unknown);
  return parsed['status'] === 'succeeded' ? object(parsed['result']) : {};
}
