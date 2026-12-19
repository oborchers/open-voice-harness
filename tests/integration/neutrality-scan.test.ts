import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { scanPolicies, neutrality } from '../../scripts/policy';
import { trackedNeutrality } from '../../scripts/neutrality';
import references from '../fixtures/neutrality-references.json';
import invalid from '../fixtures/neutrality-generic.json';
import { withoutGitEnvironment } from '../../scripts/environment';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { force: true, recursive: true })));
function checkout() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-scan-'));
  roots.push(root);
  function git(args: string[]) {
    const result = Bun.spawnSync(['git', ...args], {
      cwd: root,
      env: withoutGitEnvironment(),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(result.exitCode).toBe(0);
  }
  git(['init', '--quiet']);
  return { root, git };
}
const scanner = resolve('scripts/neutrality.ts');
function scan(root: string, patterns?: string) {
  const env = withoutGitEnvironment();
  delete env['OVH_PRIVATE_PATTERNS'];
  if (patterns) env['OVH_PRIVATE_PATTERNS'] = patterns;
  const result = Bun.spawnSync([process.execPath, scanner], {
    cwd: root,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: result.exitCode,
    output: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr),
  };
}
test('tracked-file command checks documentation and filenames, rejects injected private patterns, and does not print content', () => {
  const { root, git } = checkout();
  writeFileSync(join(root, 'guide.md'), 'A neutral guide.');
  git(['add', 'guide.md']);
  expect(scan(root)).toMatchObject({ code: 0 });
  expect(scan(root).output).toContain('no private patterns loaded');
  // The pattern file is outside the disposable Git checkout, as for a real user.
  const external = mkdtempSync(join(tmpdir(), 'ovh-private-pattern-fixture-'));
  roots.push(external);
  const config = join(external, 'patterns.json');
  copyFileSync(resolve('tests/fixtures/neutrality-private.json'), config);
  copyFileSync(resolve('tests/fixtures/neutrality-private.txt'), join(root, 'guide.md'));
  const rejected = scan(root, config);
  expect(rejected.code).not.toBe(0);
  expect(rejected.output).toContain('guide.md: synthetic identity');
  expect(rejected.output).not.toContain('Aster Example');
  const previous = process.env['OVH_PRIVATE_PATTERNS'];
  process.env['OVH_PRIVATE_PATTERNS'] = config;
  try {
    expect(() => scanPolicies([join(root, 'guide.md')], false)).toThrow('synthetic identity');
  } finally {
    if (previous === undefined) delete process.env['OVH_PRIVATE_PATTERNS'];
    else process.env['OVH_PRIVATE_PATTERNS'] = previous;
  }
  writeFileSync(join(root, 'guide.md'), 'Neutral again.');
  writeFileSync(join(root, 'aster-fixture.md'), 'Neutral content.');
  git(['add', 'aster-fixture.md']);
  expect(scan(root, config).output).toContain('aster-fixture.md: synthetic identity');
  expect(scan(root, join(external, 'missing.json'))).toMatchObject({ code: 0 });
  expect(scan(root, join(external, 'missing.json')).output).toContain('no private patterns loaded');
});
test('generic patterns reject home paths, internal hosts, credential prefixes and orchestration outside narrow exceptions', () => {
  const config = { patterns: [] };
  for (const text of invalid) {
    expect(trackedNeutrality('docs/guide.md', text, config).length).toBeGreaterThan(0);
  }
  const fixture = readFileSync(resolve('tests/fixtures/neutrality.txt'), 'utf8');
  expect(trackedNeutrality('docs/guide.md', fixture, config)).toContain(
    'docs/guide.md: personal orchestration',
  );
  expect(trackedNeutrality('tests/fixtures/neutrality.txt', fixture, config)).toEqual([]);
  expect(trackedNeutrality('research/note.md', invalid[0]!, config)).toContain(
    'research/note.md: personal home path',
  );
});

test('public repository references exempt only their URL, and generic exceptions never bypass private patterns', () => {
  const config = {
    patterns: [{ label: 'synthetic identity', pattern: 'aster-fixture|Aster Example' }],
  };
  const url = references.url;
  expect(trackedNeutrality('install/installer.sh', url, config)).toEqual([]);
  expect(trackedNeutrality('packaging/formula.rb', url, config)).toEqual([]);
  for (const path of ['CONTRIBUTING.md', 'SECURITY.md', '.github/ISSUE_TEMPLATE/config.yml']) {
    expect(trackedNeutrality(path, url, config)).toEqual([]);
    expect(trackedNeutrality(path, url + '\n' + references.identity, config)).toContain(
      `${path}: synthetic identity`,
    );
  }
  expect(
    trackedNeutrality('install/installer.sh', url + '\n' + references.identity, config),
  ).toContain('install/installer.sh: synthetic identity');
  expect(trackedNeutrality('docs/unrelated.md', url, config)).toContain(
    'docs/unrelated.md: synthetic identity',
  );
  const sameLabel = { patterns: [{ label: 'personal orchestration', pattern: 'Aster Example' }] };
  expect(trackedNeutrality('research/note.md', references.identity, sameLabel)).toHaveLength(1);
});

test('official model hosts are allowed only in their adapter and do not exempt other hosts', () => {
  const path = 'packages/live/src/model-provider.ts';
  for (const host of ['api.anthropic.com', 'api.openai.com']) {
    const url = `https://${host}/v1`;
    expect(neutrality(path, url, { patterns: [] })).toEqual([]);
    expect(neutrality('packages/agents/src/model-provider.ts', url, { patterns: [] })).toHaveLength(
      1,
    );
  }
  expect(neutrality(path, 'https://other.example.net/v1', { patterns: [] })).toHaveLength(1);
});

test('only the exact project release endpoint is allowed in the update check', () => {
  const path = 'packages/server/src/platform/release-settings.ts';
  const config = { patterns: [] };
  const url = 'https://api.github.com/repos/oborchers/open-voice-harness/releases/latest';
  expect(neutrality(path, `'${url}'`, config)).toEqual([]);
  expect(neutrality('packages/core/src/settings/config.ts', `'${url}'`, config)).toHaveLength(1);
  expect(neutrality(path, `'${url}/assets'`, config)).toHaveLength(1);
  expect(neutrality(path, `'${url.replace('oborchers', 'other')}'`, config)).toHaveLength(1);
  expect(neutrality(path, `'${url}' 'https://private.example.org'`, config)).toHaveLength(1);
});

test('license attribution exempts only the copyright line from private identity checks', () => {
  const config = { patterns: [{ label: 'synthetic identity', pattern: references.identity }] };
  const attribution = `Copyright (c) 2026 ${references.identity}\n`;
  expect(trackedNeutrality('LICENSE', attribution, config)).toEqual([]);
  expect(trackedNeutrality('LICENSE', attribution + references.identity, config)).toContain(
    'LICENSE: synthetic identity',
  );
  expect(trackedNeutrality('docs/guide.md', attribution, config)).toContain(
    'docs/guide.md: synthetic identity',
  );
  expect(trackedNeutrality('LICENSE', attribution + invalid[0], config)).toContain(
    'LICENSE: personal home path',
  );
});

test('the runtime contract only exempts the inline example reference', () => {
  const path = 'docs/runtime-contract.md';
  const contract = readFileSync(resolve(path), 'utf8');
  const fixture = readFileSync(resolve('tests/fixtures/neutrality.txt'), 'utf8');
  const config = { patterns: [] };
  expect(contract).toMatch(/`examples\/[^/]+\/profile\.toml`/);
  expect(trackedNeutrality(path, contract, config)).toEqual([]);
  expect(trackedNeutrality(path, contract + '\n' + fixture, config)).toContain(
    `${path}: personal orchestration`,
  );
});
