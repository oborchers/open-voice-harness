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
      if?: string;
      needs?: string;
      permissions?: Record<string, string>;
      steps: { if?: string; uses?: string; run?: string; with?: Record<string, string> }[];
      strategy?: { matrix: { os?: string[]; include?: { target: string; runner: string }[] } };
    }
  >;
};
async function workflow(name: string): Promise<Workflow> {
  return Bun.YAML.parse(await Bun.file(`.github/workflows/${name}.yml`).text()) as Workflow;
}

test('PR checks cover Linux and macOS, Bun and dependency caches, cancellation and the unchanged local gate', async () => {
  const check = await workflow('check');
  expect(Object.keys(check.jobs)).toEqual(['check']);
  expect(Object.keys(check.on).sort()).toEqual(['pull_request', 'push']);
  expect(check.permissions).toEqual({ contents: 'read' });
  expect(check.concurrency['cancel-in-progress']).toBe(true);
  expect(check.concurrency.group).toContain('github.ref');
  const job = check.jobs.check!;
  expect(check.on.push).toEqual({ branches: ['main'] });
  expect(job.strategy?.matrix.os).toEqual(['ubuntu-latest', 'macos-latest']);
  expect(job['runs-on']).toBe('${{ matrix.os }}');
  expect(job.permissions).toBeUndefined();
  expect(
    job.steps.find((step) => step.uses?.startsWith('oven-sh/setup-bun@'))?.with?.['bun-version'],
  ).toBe('1.4.5');
  expect(job.steps.filter((step) => step.uses?.startsWith('actions/cache@'))).toHaveLength(3);
  const paths = job.steps.flatMap((step) => step.with?.path ?? []);
  expect(paths).toContain('~/.bun');
  expect(paths.some((path) => path.includes('node_modules'))).toBe(true);
  expect(job.steps.some((step) => step.with?.key?.includes("hashFiles('bun.lock')"))).toBe(true);
  expect(
    Number(
      job.steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'],
    ),
  ).toBe(0);
  expect(job.steps.some((step) => step.run === 'bun run check')).toBe(true);
});

test('platform builds cover all targets and only manual tag dispatch can create a draft', async () => {
  const builds = await workflow('platform-builds');
  expect(builds.on).toEqual({ push: { tags: ['v*'] }, workflow_dispatch: null });
  expect(builds.permissions).toEqual({ contents: 'read' });
  const job = builds.jobs.build!;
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
  expect(job.steps.some((step) => step.uses?.startsWith('actions/upload-artifact@'))).toBe(true);
  expect(job.steps.every((step) => !step.run?.includes('gh release'))).toBe(true);
  expect(job.permissions).toBeUndefined();
  const caches = job.steps.filter((step) => step.uses?.startsWith('actions/cache@'));
  expect(caches).toHaveLength(2);
  expect(caches.every((step) => step.if === "github.ref_type != 'tag'")).toBe(true);
  const release = builds.jobs.release!;
  expect(release.needs).toBe('build');
  expect(release.if).toBe(
    "github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/tags/v')",
  );
  expect(release.permissions).toEqual({
    contents: 'write',
    'id-token': 'write',
    attestations: 'write',
  });
  const provenance = release.steps.find((step) =>
    step.uses?.startsWith('actions/attest-build-provenance@'),
  );
  expect(provenance?.with?.['subject-path']?.trim().split('\n')).toEqual([
    'release-assets/ovh-darwin-arm64.tar.gz',
    'release-assets/ovh-darwin-x64.tar.gz',
    'release-assets/ovh-linux-arm64.tar.gz',
    'release-assets/ovh-linux-x64.tar.gz',
  ]);
  expect(release.steps.some((step) => step.run?.includes('render-formula.py'))).toBe(true);
  expect(
    release.steps.some(
      (step) =>
        step.run?.includes('gh release create') && step.run.includes('--draft --verify-tag'),
    ),
  ).toBe(true);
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
