import { readLayer, writeLayer } from './runtime';

/** What the last lookup left in the OVH home, so that a restart need not ask again. */
export interface ReleaseRecord {
  checkedAt: number;
  latest?: string;
}

function read(path: string): ReleaseRecord | undefined {
  try {
    const saved = readLayer(path) as Partial<ReleaseRecord> | undefined;
    if (typeof saved?.checkedAt !== 'number') return;
    return {
      checkedAt: saved.checkedAt,
      ...(typeof saved.latest === 'string' ? { latest: saved.latest } : {}),
    };
  } catch {
    // A damaged record only costs one more lookup.
    return;
  }
}

export function releaseRecord(home: string) {
  const path = `${home}/state/update-seen.toml`;
  let seen = read(path);
  return {
    get: () => seen,
    set(next: ReleaseRecord) {
      seen = next;
      try {
        writeLayer(path, next);
      } catch {
        // The lookup still counts for this run.
      }
    },
  };
}
