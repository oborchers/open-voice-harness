import { expect, test } from 'bun:test';

test('distribution provides four targets, an installer, a formula and active workflows', async () => {
  const pkg = (await Bun.file('package.json').json()) as { scripts: Record<string, string> };
  expect(pkg.scripts['build:distribution']).toBeDefined();
  for (const file of [
    'scripts/distribution.ts',
    'scripts/distribution-smoke.ts',
    'install/ovh-installer.sh',
    'packaging/homebrew/ovh.rb',
    '.github/workflows/check.yml',
    '.github/workflows/platform-builds.yml',
  ])
    expect(await Bun.file(file).exists()).toBe(true);
});

type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<
    string,
    {
      'runs-on': string;
      container?: { image: string; options?: string };
      name?: string;
      if?: string;
      needs?: string | string[];
      permissions?: Record<string, string>;
      steps: {
        if?: string;
        uses?: string;
        run?: string;
        with?: Record<string, string | boolean>;
      }[];
      strategy?: { matrix: { shard?: number[]; include?: { target: string; runner: string }[] } };
    }
  >;
};
async function workflow(name: string): Promise<Workflow> {
  return Bun.YAML.parse(await Bun.file(`.github/workflows/${name}.yml`).text()) as Workflow;
}

test('PR checks run only on Linux and retain caching, cancellation and the full local gate', async () => {
  const check = await workflow('check');
  const parts = ['static', 'build', 'unit', 'integration', 'browser', 'coverage'];
  expect(Object.keys(check.jobs)).toEqual([...parts, 'check']);
  expect(Object.keys(check.on).sort()).toEqual(['pull_request', 'push']);
  expect(check.on.push).toEqual({ branches: ['main'] });
  expect(check.permissions).toEqual({ contents: 'read' });
  expect(check.concurrency['cancel-in-progress']).toBe(true);
  expect(check.concurrency.group).toContain('github.ref');
  for (const [name, job] of Object.entries(check.jobs)) {
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job.permissions).toBeUndefined();
    if (name === 'check') {
      expect(job.name).toBe('check (ubuntu-latest)');
      expect(job.if).toBe('always()');
      expect(job.needs).toEqual(parts);
      expect(job.steps[0]?.run).toContain("job['result'] != 'success'");
      continue;
    }
    expect(
      job.steps.find((step) => step.uses?.startsWith('oven-sh/setup-bun@'))?.with?.['bun-version'],
    ).toBe('1.4.5');
    const caches = job.steps.filter((step) => step.uses?.startsWith('actions/cache@'));
    // Static and coverage also keep their Go tools, browser the system packages of WebKit.
    expect(caches).toHaveLength(['static', 'coverage', 'browser'].includes(name) ? 3 : 2);
    const paths = caches.flatMap((step) => step.with?.path ?? []);
    expect(paths).toContain('~/.bun');
    expect(paths.some((path) => String(path).includes('node_modules'))).toBe(true);
    expect(caches.some((step) => String(step.with?.key).includes("hashFiles('bun.lock')"))).toBe(
      true,
    );
    expect(
      Number(
        job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'],
      ),
    ).toBe(0);
    const command =
      name === 'integration' || name === 'browser'
        ? `bun run check ${name} \${{ matrix.shard }}`
        : name === 'coverage'
          ? 'bun run check coverage sharded'
          : `bun run check ${name}`;
    expect(job.steps.some((step) => step.run === command)).toBe(true);
  }
  expect(check.jobs.integration?.strategy?.matrix.shard).toEqual([1, 2, 3, 4]);
  expect(check.jobs.browser?.strategy?.matrix.shard).toEqual([1, 2, 3, 4]);
  expect(check.jobs.integration?.needs).toBe('build');
  expect(check.jobs.browser?.needs).toBe('build');
  expect(check.jobs.coverage?.needs).toEqual(['unit', 'integration']);
});

test('tag pushes publish after all platform and Homebrew checks', async () => {
  const builds = await workflow('platform-builds');
  expect(Object.keys(builds.on).sort()).toEqual(['push', 'workflow_dispatch']);
  expect(builds.on.push).toEqual({ tags: ['v[0-9]+.[0-9]+.[0-9]+'] });
  expect(builds.permissions).toEqual({ contents: 'read' });
  const validation = builds.jobs.validate!;
  expect(validation.permissions).toBeUndefined();
  const preflight = validation.steps.find((step) => step.run?.includes('git merge-base'))?.run;
  expect(preflight).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
  expect(preflight).toContain('package.json');
  expect(preflight).toContain('.claude-plugin/marketplace.json');
  expect(preflight).toContain('release-notes.py');
  // A manual run rehearses before the paid check, so only a tag is held back.
  const gate = validation.steps.find((step) => step.run?.includes('release-gate.ts'))?.run;
  expect(gate).toContain('== push ]]; then\n  bun scripts/release-gate.ts\nelse');
  expect(gate).toContain('release-gate.ts --notice');
  const job = builds.jobs.build!;
  expect(job.needs).toBe('validate');
  expect(job.strategy?.matrix.include?.map((item) => item.target).sort()).toEqual([
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-x64',
  ]);
  expect(job.steps.some((step) => step.run?.startsWith('bun run build:distribution'))).toBe(true);
  expect(job.steps.some((step) => step.run?.startsWith('bun scripts/distribution-smoke.ts'))).toBe(
    true,
  );
  expect(
    job.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.with,
  ).toMatchObject({ overwrite: true });
  expect(job.steps.every((step) => !step.run?.includes('gh release'))).toBe(true);
  expect(job.permissions).toBeUndefined();
  expect(job.strategy?.matrix.include?.find((item) => item.target === 'darwin-x64')?.runner).toBe(
    'macos-15-intel',
  );
  expect(
    job.steps.find((step) => step.run?.startsWith('bun scripts/distribution-smoke.ts'))?.if,
  ).toBeUndefined();
  expect(job.steps.find((step) => step.run?.includes('docker run --rm --network=none'))?.if).toBe(
    "runner.os == 'Linux'",
  );
  const homebrew = builds.jobs.homebrew!;
  expect(homebrew.needs).toBe('build');
  expect(homebrew.permissions).toBeUndefined();
  expect(homebrew['runs-on']).toBe('ubuntu-latest');
  expect(
    homebrew.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.with,
  ).toMatchObject({ overwrite: true });
  const brewGate = homebrew.steps.find((step) => step.run?.includes('render-formula.py'))?.run;
  for (const command of [
    'brew style',
    'brew audit --formula',
    'brew install --formula',
    'brew test',
  ])
    expect(brewGate).toContain(command);
  expect(brewGate).toContain('ghcr.io/homebrew/brew');
  expect(brewGate).toContain('release-assets/ovh-linux-x64.tar.gz');
  expect(brewGate).not.toContain('darwin');
  const release = builds.jobs.release!;
  expect(release.needs).toBe('homebrew');
  expect(release.if).toBe("github.event_name == 'push'");
  expect(release.permissions).toEqual({
    contents: 'write',
    'id-token': 'write',
    attestations: 'write',
  });
  const provenance = release.steps.find((step) =>
    step.uses?.startsWith('actions/attest-build-provenance@'),
  );
  expect(String(provenance?.with?.['subject-path']).trim().split('\n')).toEqual([
    'release-assets/ovh-darwin-arm64.tar.gz',
    'release-assets/ovh-darwin-x64.tar.gz',
    'release-assets/ovh-linux-arm64.tar.gz',
    'release-assets/ovh-linux-x64.tar.gz',
  ]);
  expect(release.steps.some((step) => step.run?.includes('release-notes.py'))).toBe(true);
  const publish = release.steps.find((step) => step.run?.includes('gh release create'))!.run!;
  expect(publish).toContain('--draft --verify-tag');
  expect(publish).toContain('--notes-file ../release-notes.md');
  expect(publish).toContain('gh release view "$TAG" --json isDraft');
  expect(publish).toContain('gh release upload "$TAG" "${assets[@]}" --clobber');
  expect(publish.indexOf('gh release upload')).toBeLessThan(publish.indexOf('--json assets'));
  expect(publish.indexOf('--json assets')).toBeLessThan(
    publish.indexOf('gh release edit "$TAG" --draft=false'),
  );
  expect(publish).not.toContain('--generate-notes');
});

test('active workflows pin every action to a commit and Go to an exact version', async () => {
  for (const name of ['check', 'platform-builds']) {
    const parsed = await workflow(name);
    for (const job of Object.values(parsed.jobs)) {
      for (const step of job.steps) {
        if (step.uses) expect(step.uses).toMatch(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+@[a-f0-9]{40}$/);
        if (step.uses?.startsWith('actions/setup-go@'))
          expect(step.with?.['go-version']).toBe('1.27.4');
      }
    }
  }
});

test('release notes stop at the next version and require a matching section', () => {
  const extract = (tag: string) =>
    Bun.spawnSync(['python3', 'packaging/release-notes.py', tag, '/dev/stdin'], {
      stdin: Buffer.from(
        '# Changelog\n\n## v1.2.3\n\n### Changes\n\nFix startup.\n\n## v1.2.2\n\nPrior release.\n',
      ),
      stdout: 'pipe',
      stderr: 'pipe',
    });
  const notes = extract('v1.2.3');
  expect(notes.exitCode).toBe(0);
  expect(notes.stdout.toString()).toBe('### Changes\n\nFix startup.\n');
  expect(extract('v1.2').exitCode).toBe(1);
});
