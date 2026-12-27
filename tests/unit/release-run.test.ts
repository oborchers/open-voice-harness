/** The release mode of the probe with made-up runs: what it saves and what it never runs again. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate } from '../../scripts/release-gate';
import { readResults } from '../../scripts/release-results';
import { runRelease, type Release } from '../live/tool-choice/release';
import { made, provider, stamp, sums } from '../fixtures/release-run';

async function folder<T>(use: (path: string) => Promise<T>): Promise<T> {
  const path = mkdtempSync(join(tmpdir(), 'ovh-release-run-'));
  try {
    return await use(path);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

type Hit = Parameters<typeof made>[0];

async function check(path: string, hit: Hit = () => true, change: Partial<Release> = {}) {
  const asked: string[] = [];
  const outcome = await runRelease({
    ...{ provider, target: '1.2.3', folder: path, stamp: stamp() },
    suite: made(hit, asked),
    ...change,
  });
  return { ...outcome, asked };
}

const gated = (path: string, tools = 't') =>
  gate({
    providers: [provider],
    folder: path,
    checksum: (_provider, flow) => sums(tools)(flow),
    version: '1.2.3',
  });

test('measures 44 runs without a miss, saves them and passes the gate with them', async () => {
  await folder(async (path) => {
    const first = await check(path);
    expect(first.asked).toHaveLength(44);
    expect(first.asked).toContain('session-de typed');
    expect(first.asked).not.toContain('interrupt-de typed');
    expect(gated(path).open).toEqual([]);
    expect((await check(path)).asked).toEqual([]);
  });
});

test('starts a failed flow again only after its code changed, and keeps the failure', async () => {
  await folder(async (path) => {
    const failing: Hit = (name) => !name.startsWith('interrupt');
    const first = await check(path, failing);
    expect(first.asked.filter((name) => name.startsWith('interrupt'))).toHaveLength(2);
    expect(gated(path).lines).toContain(
      '  interrupt, all cases and inputs: FAILED the flow, 0 of 2 runs hit',
    );
    // The same state: nothing is replaced and nothing runs.
    expect((await check(path)).asked).toEqual([]);
    expect(gated(path).open).toEqual([provider]);

    const fixed = await check(path, () => true, { stamp: stamp('u') });
    expect(fixed.asked).toHaveLength(44);
    expect(gated(path, 'u').open).toEqual([]);
    expect(gated(path, 'u').lines).toContain(
      '  interrupt: failed before on abc (2030-01-02), 0 of 2 runs hit, the code changed since',
    );
    // Back on the failed state, the failure counts as before.
    expect((await check(path)).asked.filter((name) => name.startsWith('interrupt'))).toEqual([]);
  });
});

test('brings a miss back that was waiting for its second stage when the code went back', async () => {
  await folder(async (path) => {
    let missed = false;
    const once: Hit = (name) => {
      if (!name.startsWith('session') || missed) return true;
      missed = true;
      return false;
    };
    // The limit stops the check before the second stage of the flow with the miss.
    const asked: string[] = [];
    await runRelease({
      ...{ provider, target: '1.2.3', folder: path, stamp: stamp() },
      suite: { ...made(once, asked), maxUsd: 0.35 },
    });
    const sessionRuns = () =>
      readResults(provider, path)
        .results.filter((entry) => entry.flow === 'session' && entry.commit === 'abc')
        .map(({ runs, hits }) => [runs, hits]);
    const before = sessionRuns();
    expect(before.some(([runs, hits]) => hits! < runs!)).toBe(true);
    await check(path, () => true, { stamp: stamp('u') });
    expect(sessionRuns()).toEqual(before);
  });
});

test('a run that broke off stays counted and is made up for once', async () => {
  await folder(async (path) => {
    let calls = 0;
    await check(path, () => {
      if (++calls === 4) throw new Error('lost network');
      return true;
    });
    const saved = readResults(provider, path).results;
    const sum = (key: 'runs' | 'unknown') => saved.reduce((all, entry) => all + entry[key], 0);
    expect([calls, sum('runs'), sum('unknown')]).toEqual([45, 44, 1]);
  });
});

test('saves the attempt before the call', async () => {
  await folder(async (path) => {
    const open: number[] = [];
    await check(path, () => {
      const saved = readResults(provider, path).results;
      open.push(saved.reduce((all, entry) => all + entry.unknown, 0));
      return true;
    });
    expect(new Set(open)).toEqual(new Set([1]));
  });
});

test('leaves a case unchecked after two unknown outcomes', async () => {
  await folder(async (path) => {
    const lost: Hit = (name, request) =>
      name === 'own-de' && request.input === 'speech' ? null : true;
    const { asked } = await check(path, lost);
    // Once and once again.
    expect(asked.filter((name) => name === 'own-de speech')).toHaveLength(2);
    expect((await check(path)).asked).toEqual([]);
    expect(gated(path).lines).toContain('  own-de speech: not checked, 2 attempts told no outcome');
  });
});

test('gives up after three broken runs in a row', async () => {
  await folder(async (path) => {
    const outcome = await check(path, () => null);
    expect(outcome.aborted).toBe('repeated_errors');
    expect(outcome.asked).toHaveLength(3);
  });
});

test('stops before a run that no longer fits its limit', async () => {
  await folder(async (path) => {
    const asked: string[] = [];
    const suite = { ...made(() => true, asked), maxUsd: 0.2 };
    const outcome = await runRelease({
      ...{ provider, target: '1.2.3', folder: path, stamp: stamp() },
      suite,
    });
    expect(outcome.aborted).toBe('cost_limit');
    expect(outcome.chargedUsd).toBeLessThanOrEqual(0.2);
    expect(asked.length).toBeGreaterThan(0);
  });
});
