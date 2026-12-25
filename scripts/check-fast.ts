import { run, runAsync } from './run';
import { checkQuality } from './check-quality';
import { changedTests } from './check-affected';

if (Bun.version !== '1.4.5') throw new Error('Use Bun 1.4.5');
const results = await Promise.allSettled([
  checkQuality(true),
  runAsync(['bun', 'test', '--preload', './tests/unit/preload.ts', 'tests/unit']),
]);
for (const result of results) if (result.status === 'rejected') throw result.reason;
const requested = process.argv.slice(2).filter((arg) => arg !== '--');
for (const path of requested)
  if (
    !/^tests\/(integration|browser)\/.+\.test\.ts$/.test(path) ||
    !(await Bun.file(path).exists())
  )
    throw new Error(`Expected an integration or browser test file: ${path}`);
const selected = [...new Set([...(await changedTests()), ...requested])];
console.log(`Affected tests (${selected.length}):\n${selected.join('\n')}`);
if (selected.length) {
  run(['bun', 'run', 'build']);
  if (selected.some((path) => path.includes('/distribution')))
    run(['bun', 'scripts/distribution.ts', '--target=native']);
  const integration = selected.filter((path) => path.startsWith('tests/integration/'));
  if (integration.length) run(['bun', 'test', ...integration]);
  const browser = selected.filter((path) => path.startsWith('tests/browser/'));
  if (browser.length) {
    run(['bun', 'node_modules/.bin/playwright', 'install', 'chromium', '--only-shell']);
    run(['bun', 'node_modules/.bin/playwright', 'install', 'webkit']);
    run(['bun', 'test', ...browser]);
  }
}
console.log('Fast checks passed. Full verification runs in Linux CI.');
