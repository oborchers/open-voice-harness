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
    execFileSync('git', args, { cwd, encoding: 'utf8', input, env }).trim();

  try {
    git(['init', '--bare', '--template=', '--object-format=sha1', '-b', 'topic']);
    // Import the empty commits and initial refs in one process. The marks name commits in the stream.
    const [shared, topic, before, latest] = git(
      ['fast-import', '--quiet'],
      `commit refs/heads/topic
mark :1
committer Test <test@example.invalid> 946684800 +0000
data <<END
Shared history
END

commit refs/heads/topic
mark :2
committer Test <test@example.invalid> 946684800 +0000
data <<END
Topic change already on fork main
END
from :1

commit refs/remotes/upstream/main
mark :3
committer Test <test@example.invalid> 946684800 +0000
data <<END
Upstream change
END
from :1

commit refs/heads/main
mark :4
committer Test <test@example.invalid> 946684800 +0000
data <<END
Merge topic
END
from :3
merge :2

commit refs/remotes/origin/main
mark :5
committer Test <test@example.invalid> 946684800 +0000
data <<END
Second commit in the push
END
from :4

reset refs/remotes/origin/main
from :2

reset refs/remotes/origin/contribution-target
from :2

get-mark :1
get-mark :2
get-mark :3
get-mark :5
done
`,
    ).split('\n');
    if (!shared || !topic || !before || !latest) {
      throw new Error('Git did not return all four baseline fixture commits.');
    }

    git(['remote', 'add', 'origin', 'https://example.invalid/fork.git']);
    expect(await checkBase(env, cwd)).toBe(topic);

    git(['remote', 'add', 'upstream', 'https://example.invalid/project.git']);
    expect(await checkBase(env, cwd)).toBe(shared);
    expect(await checkBase({ ...env, GITHUB_BASE_REF: 'contribution-target' }, cwd)).toBe(topic);

    git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    const eventPath = join(cwd, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ pull_request: { base: { sha: before } } }));
    expect(
      await checkBase(
        {
          ...env,
          GITHUB_BASE_REF: 'contribution-target',
          GITHUB_EVENT_NAME: 'pull_request',
          GITHUB_EVENT_PATH: eventPath,
        },
        cwd,
      ),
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
