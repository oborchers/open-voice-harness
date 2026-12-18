import { scanTracked } from './neutrality';
import { scanPolicies, scanLiveProviderNeutrality } from './policy';
import { productionLicenses, audit } from './supply';
import { run } from './run';
import { fixtures } from './fixtures';
import { withoutGitEnvironment } from './environment';
import { assertOperationRemovals, oasdiffExceptions } from './contract-policy';
import { checkBase } from './check-base';
import { checkQuality } from './check-quality';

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
await checkQuality();
run(['bun', '--bun', 'node_modules/.bin/knip']);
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
for (const path of ['apps', 'schemas', 'scripts', 'tests'])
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
