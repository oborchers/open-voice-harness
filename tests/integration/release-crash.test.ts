/** A release check whose process dies in the middle of a run, and the one that follows. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResults } from '../../scripts/release-results';

/** Measures the release check with made-up hits and dies during the run `dies`. */
const measure = (folder: string, dies: number) =>
  Bun.spawnSync([
    process.execPath,
    '-e',
    `import { madeRelease } from './tests/fixtures/release-run';
     import { runRelease } from './tests/live/tool-choice/release';
     let calls = 0;
     await runRelease(madeRelease(${JSON.stringify(folder)}, () => {
       if (++calls === ${dies}) process.exit(9);
       return true;
     }));`,
  ]);

test('keeps the runs before a crash and the attempt that it broke off', () => {
  const path = mkdtempSync(join(tmpdir(), 'ovh-release-crash-'));
  try {
    const sum = (key: 'runs' | 'unknown') =>
      readResults('gemini-live', path).results.reduce((all, entry) => all + entry[key], 0);
    expect(measure(path, 4).exitCode).toBe(9);
    expect([sum('runs'), sum('unknown')]).toEqual([3, 1]);
    // The next check measures only the rest.
    expect(measure(path, 0).exitCode).toBe(0);
    expect([sum('runs'), sum('unknown')]).toEqual([44, 1]);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}, 30000);
