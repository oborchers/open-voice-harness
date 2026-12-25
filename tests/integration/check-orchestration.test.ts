import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoverageMap } from 'istanbul-lib-coverage';
import { createInstrumenter } from 'istanbul-lib-instrument';
import { affectedTests, runtimeManifest, sourceReferences } from '../../scripts/check-affected';
import {
  browserFiles,
  integrationFiles,
  partitionTests,
  testSeconds,
} from '../../scripts/check-shards';
import { coverageFailures, coverageReport } from '../../scripts/coverage';

test.each([
  ['integration', integrationFiles],
  ['browser', browserFiles],
])('%s shards run every discovered test exactly once', (kind, filesOf) => {
  const all = filesOf();
  const shards = ['1', '2', '3', '4'].flatMap((shard) => filesOf(shard));
  expect(shards.sort()).toEqual(all);
  expect(() => filesOf('5')).toThrow(`Unknown ${kind} shard`);
});

test('shards balance measured seconds and keep files that have none', () => {
  const seconds = { slow: 30, middle: 20, short: 10 };
  const files = ['new', 'short', 'slow', 'middle'];
  expect(partitionTests(files, 1, 2, seconds)).toEqual(['new', 'slow']);
  expect(partitionTests(files, 2, 2, seconds)).toEqual(['middle', 'short']);
  expect(() => partitionTests(files, 0, 4)).toThrow('Invalid test shard');
  // A renamed or removed file would otherwise lose its weight unnoticed.
  const known = new Set([...integrationFiles(), ...browserFiles()]);
  expect(Object.keys(testSeconds).filter((file) => !known.has(file))).toEqual([]);
});

test('affected tests include transitive dependents, helpers, deleted sources and changed tests', () => {
  const graph = new Map([
    ['helper.ts', ['removed.ts']],
    ['tests/integration/a.test.ts', ['helper.ts']],
    ['tests/browser/b.test.ts', ['helper.ts']],
    ['cycle.ts', ['helper.ts', 'cycle.ts']],
    ['tests/integration/unrelated.test.ts', ['other.ts']],
  ]);
  const tests = [...graph.keys()].filter((path) => path.endsWith('.test.ts'));
  expect(affectedTests(['removed.ts'], graph, tests)).toEqual([
    'tests/browser/b.test.ts',
    'tests/integration/a.test.ts',
  ]);
  expect(affectedTests(['tests/integration/unrelated.test.ts'], graph, tests)).toEqual([
    'tests/integration/unrelated.test.ts',
  ]);
  expect(affectedTests(['docs/guide.md'], graph, tests)).toEqual([]);
});

test('coverage merges complementary branches before applying unchanged per-module floors', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-check-coverage-'));
  try {
    const path = join(process.cwd(), 'packages/core/src/merge-example.ts');
    const instrumenter = createInstrumenter();
    instrumenter.instrumentSync('function choose(x) { return x ? 1 : 0; } choose(true);', path);
    const template = instrumenter.lastFileCoverage();
    const reports = [true, false].map((first) => {
      const report = structuredClone(template);
      for (const id of Object.keys(report.s)) report.s[id] = 1;
      for (const id of Object.keys(report.f)) report.f[id] = 1;
      for (const id of Object.keys(report.b)) report.b[id] = first ? [1, 0] : [0, 1];
      return createCoverageMap({ [path]: report }).toJSON();
    });
    const files = [join(cwd, 'one.json'), join(cwd, 'two.json')];
    await Promise.all(files.map((file, index) => Bun.write(file, JSON.stringify(reports[index]))));
    expect(coverageFailures(await coverageReport([files[0]!]))).toHaveLength(1);
    const rows = await coverageReport(files);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.branches).toBe(100);
    expect(coverageFailures(rows)).toEqual([]);
    let missingRejected = false;
    try {
      await coverageReport([...files, join(cwd, 'missing.json')]);
    } catch {
      missingRejected = true;
    }
    expect(missingRejected).toBe(true);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});

test('check script edits do not change runtime dependencies or build behavior', () => {
  const before = { dependencies: { dependency: '1' }, scripts: { build: 'build', check: 'old' } };
  const after = { ...before, scripts: { ...before.scripts, check: 'new', 'check:fast': 'fast' } };
  expect(runtimeManifest(JSON.stringify(before))).toBe(runtimeManifest(JSON.stringify(after)));
  expect(runtimeManifest(JSON.stringify(before))).not.toBe(
    runtimeManifest(JSON.stringify({ ...after, dependencies: { dependency: '2' } })),
  );
  expect(runtimeManifest(JSON.stringify(before))).not.toBe(
    runtimeManifest(JSON.stringify({ ...after, scripts: { build: 'different' } })),
  );
});

test('runtime path references select executable fixtures without linking unrelated contributor documents', () => {
  expect(
    sourceReferences(
      "readFile('AGENTS.md'); spawn('scripts/check.ts'); readFile('tests/fixtures/example.json')",
      ['AGENTS.md', 'CONTRIBUTING.md', 'scripts/check.ts', 'tests/fixtures/example.json'],
    ),
  ).toEqual(['scripts/check.ts', 'tests/fixtures/example.json']);
});

test('executed entrypoints select their callers after a transitive implementation change', () => {
  const graph = new Map([
    ['apps/cli/index.ts', ['packages/server/src/index.ts']],
    ['packages/server/src/index.ts', ['packages/core/src/feature.ts']],
    ['packages/core/src/feature.ts', []],
    ['tests/integration/cli.test.ts', []],
    ['tests/integration/unrelated.test.ts', []],
  ]);
  const sources = new Map([
    ['tests/integration/cli.test.ts', "Bun.spawn(['bun', 'apps/cli/index.ts']);"],
    ['tests/integration/unrelated.test.ts', "readFile('AGENTS.md');"],
  ]);
  expect(
    affectedTests(
      ['packages/core/src/feature.ts'],
      graph,
      ['tests/integration/cli.test.ts', 'tests/integration/unrelated.test.ts'],
      sources,
    ),
  ).toEqual(['tests/integration/cli.test.ts']);
});
