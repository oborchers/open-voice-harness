import { scanTracked } from './neutrality';
import { scanPolicies, scanLiveProviderNeutrality } from './policy';
import { productionLicenses, audit } from './supply';
import { run } from './run';
import { fixtures } from './fixtures';
import { withoutGitEnvironment } from './environment';
import { oasdiffExceptions } from './contract-policy';
import { checkBase } from './check-base';
import { checkQuality } from './check-quality';

scanTracked();
if (Bun.version !== '1.4.5') throw new Error('Use Bun 1.4.5');
run(['python3', 'tests/local-service/test_service.py']);
const base = await checkBase();
function atBase(path: string): string {
  const shown = Bun.spawnSync(['git', 'show', `${base}:${path}`], {
    env: withoutGitEnvironment(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (shown.exitCode !== 0)
    throw new Error(`${path} unavailable at ${base}: ${shown.stderr.toString().trim()}`);
  return shown.stdout.toString();
}
const baseline = atBase('schemas/openapi.json');
const ignore = oasdiffExceptions(
  await Bun.file('scripts/oasdiff-errors.txt').text(),
  atBase('scripts/oasdiff-errors.txt'),
);
run(['bun', 'install', '--frozen-lockfile', '--ignore-scripts']);
run(['bun', 'scripts/generate.ts', '--check']);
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
await Bun.write('coverage/openapi-base.json', baseline);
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
