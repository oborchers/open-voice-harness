import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBase } from '../../scripts/check-base';
import { withoutGitEnvironment } from '../../scripts/environment';

test('check baseline follows the upstream, pull request target, or previous main tip', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-check-base-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, env: withoutGitEnvironment(), encoding: 'utf8' }).trim();
  const commit = (subject: string) => {
    git('commit', '--allow-empty', '-m', subject);
    return git('rev-parse', 'HEAD');
  };

  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'commit.gpgSign', 'false');
    git('remote', 'add', 'origin', 'https://example.invalid/fork.git');
    const shared = commit('Shared history');
    git('switch', '-c', 'topic');
    const topic = commit('Topic change already on fork main');
    git('update-ref', 'refs/remotes/origin/main', topic);
    expect(await checkBase({}, cwd)).toBe(topic);

    git('remote', 'add', 'upstream', 'https://example.invalid/project.git');
    git('switch', 'main');
    const before = commit('Upstream change');
    git('update-ref', 'refs/remotes/upstream/main', before);
    git('update-ref', 'refs/remotes/origin/contribution-target', before);
    git('switch', 'topic');
    expect(await checkBase({}, cwd)).toBe(shared);
    expect(await checkBase({ GITHUB_BASE_REF: 'contribution-target' }, cwd)).toBe(shared);

    git('switch', 'main');
    git('merge', '--no-edit', 'topic');
    const eventPath = join(cwd, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ pull_request: { base: { sha: before } } }));
    expect(
      await checkBase({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventPath }, cwd),
    ).toBe(before);

    const latest = commit('Second commit in the push');
    git('update-ref', 'refs/remotes/origin/main', latest);
    writeFileSync(eventPath, JSON.stringify({ before }));
    expect(
      await checkBase(
        {
          GITHUB_EVENT_NAME: 'push',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_EVENT_PATH: eventPath,
        },
        cwd,
      ),
    ).toBe(before);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
