import { scanTracked } from './neutrality';
import { ESLint } from 'eslint';
import { scanPolicies, browserBoundary, scanLiveProviderNeutrality } from './policy';
import { productionLicenses, audit } from './supply';
import { run } from './run';
import { fixtures } from './fixtures';
import { coverageFailures, coverageReport } from './coverage';
import { withoutGitEnvironment } from './environment';
import { assertOperationRemovals, oasdiffExceptions } from './contract-policy';
import { checkBase } from './check-base';

scanTracked();
if (Bun.version !== '1.4.5') throw new Error('Use Bun 1.4.5');
run(['python3', 'tests/local-service/test_service.py']);
const base = await checkBase();
const baseline = Bun.spawnSync(['git', 'show', `${base}:schemas/openapi.json`], {
  env: withoutGitEnvironment(),
  stdout: 'pipe',
  stderr: 'pipe',
});
if (baseline.exitCode !== 0)
  throw new Error(`OpenAPI baseline unavailable at ${base}: ${baseline.stderr.toString().trim()}`);
const today = new Date().toISOString().slice(0, 10);
const ignore = oasdiffExceptions(await Bun.file('scripts/oasdiff-errors.txt').text(), today);
run(['bun', 'install', '--frozen-lockfile', '--ignore-scripts']);
run(['bun', 'scripts/generate.ts', '--check']);
assertOperationRemovals(
  baseline.stdout.toString(),
  await Bun.file('schemas/openapi.json').text(),
  today,
);
run([
  'bun',
  '--bun',
  'node_modules/.bin/prettier',
  '--check',
  'packages',
  'apps',
  'schemas/runtime.json',
  'scripts',
  'tests',
  'examples/offline',
  'package.json',
  'tsconfig.json',
  'eslint.config.mjs',
  'eslint-platform.mjs',
  'eslint-obsolete-terms.mjs',
  '.dependency-cruiser.cjs',
  'knip.json',
  '.prettierrc.json',
  'docs/runtime-contract.md',
]);
run(['bun', '--bun', 'node_modules/.bin/tsc', '--noEmit']);
run(['bun', '--bun', 'node_modules/.bin/tsc', '--noEmit', '-p', 'apps/web']);
run([
  'bun',
  '--bun',
  'node_modules/.bin/eslint',
  'packages',
  'apps',
  'scripts',
  'tests',
  'examples/offline',
]);
const advisory = new ESLint({
  overrideConfig: {
    rules: { 'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }] },
  },
});
for (const result of await advisory.lintFiles(['packages/**/*.ts', 'apps/**/*.{ts,tsx}'])) {
  for (const message of result.messages.filter((m) => m.ruleId === 'max-lines' && m.severity === 1))
    console.warn(`${result.filePath}: ${message.message}`);
}
run([
  'bun',
  '--bun',
  'node_modules/.bin/depcruise',
  'packages',
  'apps',
  '--config',
  '.dependency-cruiser.cjs',
  '--output-type',
  'err',
]);
run(['bun', '--bun', 'node_modules/.bin/knip']);
const production = [
  ...new Bun.Glob('packages/*/src/**/*.ts').scanSync('.'),
  ...new Bun.Glob('apps/cli/**/*.ts').scanSync('.'),
  ...new Bun.Glob('apps/web/**/*.{ts,tsx}').scanSync('.'),
].filter((path) => !/\/(generated|contracts)\//.test(path));
scanPolicies([...new Bun.Glob('packages/*/src/**/*.{ts,js}').scanSync('.')], false);
const liveNeutralPaths = ['packages', 'apps', 'schemas'].flatMap((root) => [
  ...new Bun.Glob(`${root}/**/*.{cts,mts,ts,tsx,cjs,mjs,js,json}`).scanSync('.'),
]);
scanLiveProviderNeutrality(['package.json', ...liveNeutralPaths]);
scanPolicies(
  ['tests/unit', 'tests/conformance'].flatMap((root) => [
    ...new Bun.Glob(`${root}/**/*.{ts,tsx}`).scanSync('.'),
  ]),
  true,
);
console.log(`${await fixtures()} invalid guardrail fixtures rejected`);
run(['bun', 'run', 'build']);
run(['bun', 'scripts/distribution.ts', '--target=native']);
const metadata = (await Bun.file('dist/web/meta.json').json()) as {
  inputs: Record<string, unknown>;
};
if (browserBoundary(Object.keys(metadata.inputs)).length)
  throw new Error('Forbidden module in browser bundle');
run(['bun', 'node_modules/.bin/playwright', 'install', 'chromium', '--only-shell']);
run(['bun', 'test', 'tests/browser/remote-oauth.test.ts']);
run(['bun', 'test', 'tests/browser/setup.test.ts']);
run(['bun', 'test', 'tests/browser/context-ring.test.ts']);
run(['bun', 'test', 'tests/browser/call-control.test.ts']);
run(['bun', 'test', 'tests/browser/call-dock.test.ts']);
run(['bun', 'test', 'tests/browser/call-cost.test.ts']);
run(['bun', 'test', 'tests/browser/tool-groups.test.ts']);
run(['bun', 'test', 'tests/browser/settings.test.ts']);
run(['bun', 'test', 'tests/browser/text-effort.test.ts']);
run(['bun', 'test', 'tests/browser/next-call-choice.test.ts']);
run(['bun', 'test', 'tests/browser/draft-restore.test.ts']);
run(['bun', 'test', 'tests/browser/live-model-selection.test.ts']);
run(['bun', 'test', 'tests/browser/composer-layout.test.ts']);
run(['bun', 'test', 'tests/browser/jump-to-end.test.ts']);
run(['bun', 'test', 'tests/browser/device-settings.test.ts']);
run(['bun', 'test', 'tests/browser/typed-after-call.test.ts']);
run(['bun', 'test', 'tests/browser/conversation-export.test.ts']);
run(['bun', 'test', 'tests/browser/conversation-link.test.ts']);
run(['bun', 'run', 'test:browser-burst']);
run(
  [
    'bun',
    'test',
    '--preload',
    './tests/coverage.preload.ts',
    '--preload',
    './tests/unit/preload.ts',
    'tests/unit',
  ],
  { env: { OVH_COVERAGE_FILE: 'coverage/unit.json' } },
);
run(['bun', 'test', '--preload', './tests/coverage.preload.ts', 'tests/integration'], {
  env: { OVH_COVERAGE_FILE: 'coverage/integration.json' },
});
const rows = await coverageReport();
const missing = production.filter(
  (path) => !path.endsWith('.d.ts') && !rows.some((row) => row.path === path),
);
const failures = [...coverageFailures(rows), ...missing.map((path) => `Missing coverage: ${path}`)];
console.table(rows);
if (failures.length) throw new Error(failures.join('\n'));
console.log(`${productionLicenses()} production package licenses allowed`);
audit();
run([
  'bun',
  '--bun',
  'node_modules/.bin/license-checker-rseidelsohn',
  '--production',
  '--excludePrivatePackages',
  '--summary',
  '--start',
  'packages/server',
]);
run(['gitleaks', 'dir', 'packages', '--no-banner', '--redact', '--config', '.gitleaks.toml']);
for (const path of ['apps', 'schemas', 'scripts', 'tests', 'coverage'])
  run(['gitleaks', 'dir', path, '--no-banner', '--redact', '--config', '.gitleaks.toml']);
run(['gitleaks', 'git', '--no-banner', '--redact', `--log-opts=${base}..HEAD`]);
await Bun.write('coverage/openapi-base.json', baseline.stdout);
await Bun.write('coverage/oasdiff-errors.txt', ignore);
run([
  'oasdiff',
  'breaking',
  'coverage/openapi-base.json',
  'schemas/openapi.json',
  '--fail-on',
  'ERR',
  '--allow-external-refs=false',
  '--err-ignore',
  'coverage/oasdiff-errors.txt',
]);
console.log(`OpenAPI and commit history checked against ${base}`);
console.log('All runtime checks passed.');
