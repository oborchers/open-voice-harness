import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBase } from '../../scripts/check-base';

test('check baseline follows the upstream, pull request target, or previous main tip', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-check-base-'));
  const env = {
    PATH: process.env['PATH'],
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      input,
      env: {
        ...env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
      },
    }).trim();

  try {
    git(['init', '--bare', '--template=', '--object-format=sha1', '-b', 'topic']);
    const tree = git(['hash-object', '-t', 'tree', '-w', '--stdin'], '');
    const commit = (subject: string, ...parents: string[]) =>
      git(['commit-tree', tree, '-m', subject, ...parents.flatMap((parent) => ['-p', parent])]);

    const shared = commit('Shared history');
    const topic = commit('Topic change already on fork main', shared);
    const before = commit('Upstream change', shared);
    const merged = commit('Merge topic', before, topic);
    const latest = commit('Second commit in the push', merged);

    git(['remote', 'add', 'origin', 'https://example.invalid/fork.git']);
    git(
      ['update-ref', '--stdin'],
      [
        `create refs/heads/topic ${topic}`,
        `create refs/heads/main ${merged}`,
        `create refs/remotes/origin/main ${topic}`,
        `create refs/remotes/origin/contribution-target ${before}`,
        `create refs/remotes/upstream/main ${before}`,
        '',
      ].join('\n'),
    );
    expect(await checkBase(env, cwd)).toBe(topic);

    git(['remote', 'add', 'upstream', 'https://example.invalid/project.git']);
    expect(await checkBase(env, cwd)).toBe(shared);
    expect(await checkBase({ ...env, GITHUB_BASE_REF: 'contribution-target' }, cwd)).toBe(shared);

    git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    const eventPath = join(cwd, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ pull_request: { base: { sha: before } } }));
    expect(
      await checkBase({ ...env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventPath }, cwd),
    ).toBe(before);

    git(
      ['update-ref', '--stdin'],
      `update refs/heads/main ${latest}\nupdate refs/remotes/origin/main ${latest}\n`,
    );
    writeFileSync(eventPath, JSON.stringify({ before }));
    expect(
      await checkBase(
        {
          ...env,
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
