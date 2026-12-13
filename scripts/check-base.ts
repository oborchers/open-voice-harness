import { withoutGitEnvironment } from './environment';

export async function checkBase(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): Promise<string> {
  function git(...args: string[]): string {
    const result = Bun.spawnSync(['git', ...args], {
      cwd,
      env: withoutGitEnvironment(env),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (result.exitCode !== 0)
      throw new Error(
        `Cannot resolve check baseline (git ${args.join(' ')}): ${result.stderr.toString().trim()}`,
      );
    return result.stdout.toString().trim();
  }

  if (env['GITHUB_EVENT_NAME'] === 'pull_request' || env['GITHUB_BASE_REF']) {
    const event = (await githubEvent(env)) as { pull_request?: { base?: { sha?: string } } };
    const target = event.pull_request?.base?.sha ?? `refs/remotes/origin/${env['GITHUB_BASE_REF']}`;
    return git('merge-base', 'HEAD', target);
  }
  if (env['GITHUB_EVENT_NAME'] === 'push' && env['GITHUB_REF'] === 'refs/heads/main') {
    const { before } = (await githubEvent(env)) as { before?: string };
    if (!before || !/^[a-f0-9]{40}$/.test(before) || /^0+$/.test(before))
      throw new Error(
        'Cannot resolve check baseline: the push event has no previous main revision.',
      );
    return git('rev-parse', '--verify', `${before}^{commit}`);
  }

  const remote = git('remote').split('\n').includes('upstream') ? 'upstream' : 'origin';
  if (remote === 'origin') console.log('Baseline: origin/main (no upstream remote)');
  return git('merge-base', 'HEAD', `refs/remotes/${remote}/main`);
}

async function githubEvent(env: NodeJS.ProcessEnv): Promise<unknown> {
  const path = env['GITHUB_EVENT_PATH'];
  return path ? Bun.file(path).json() : {};
}
