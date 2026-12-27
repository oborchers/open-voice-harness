/** A result is recorded only from a checkout that holds exactly its commit. */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withoutGitEnvironment } from '../../scripts/environment';
import { cleanTree, resultsFolder } from '../../scripts/release-results';

test('counts every change of the checkout but the recorded results', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-clean-'));
  const git = (...args: string[]) => {
    const done = Bun.spawnSync(
      ['git', '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
      { cwd: root, env: withoutGitEnvironment() },
    );
    expect(done.exitCode).toBe(0);
  };
  const put = (path: string, text: string) => writeFileSync(join(root, path), text);
  try {
    mkdirSync(join(root, resultsFolder), { recursive: true });
    put('code.ts', 'one');
    put(`${resultsFolder}/gpt-live.json`, '{}');
    git('init', '--quiet');
    git('add', '.');
    git('commit', '--quiet', '-m', 'start');
    expect(cleanTree(root)).toBe(true);
    // One recording must not stop the next one.
    put(`${resultsFolder}/gpt-live.json`, '{"results":[]}');
    put(`${resultsFolder}/gemini-live.json`, '{}');
    expect(cleanTree(root)).toBe(true);
    put('new.ts', 'untracked');
    expect(cleanTree(root)).toBe(false);
    rmSync(join(root, 'new.ts'));
    put('code.ts', 'two');
    expect(cleanTree(root)).toBe(false);
    git('add', '.');
    expect(cleanTree(root)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
