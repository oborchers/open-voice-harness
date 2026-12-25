import { run } from './run';
import { browserBoundary } from './policy';
import { verifyCoverage } from './coverage';
import { browserFiles, integrationFiles } from './check-shards';

const parts = ['static', 'build', 'browser', 'unit', 'integration', 'coverage'] as const;
type Part = (typeof parts)[number];
const part = process.argv[2];
if (Bun.version !== '1.4.5') throw new Error('Use Bun 1.4.5');
if (part && !parts.includes(part as Part)) throw new Error(`Unknown check part: ${part}`);
for (const selected of part ? [part as Part] : parts) await check(selected);
console.log(part ? `${part} checks passed.` : 'All runtime checks passed.');

async function check(part: Part): Promise<void> {
  switch (part) {
    case 'static':
      run(['bun', 'scripts/check-static.ts']);
      break;
    case 'build': {
      run(['bun', 'run', 'build']);
      run(['bun', 'scripts/distribution.ts', '--target=native']);
      const metadata = (await Bun.file('dist/web/meta.json').json()) as {
        inputs: Record<string, unknown>;
      };
      if (browserBoundary(Object.keys(metadata.inputs)).length)
        throw new Error('Forbidden module in browser bundle');
      break;
    }
    case 'browser': {
      const files = browserFiles(process.argv[3]);
      run(['bun', 'node_modules/.bin/playwright', 'install', 'chromium', '--only-shell']);
      run(['bun', 'node_modules/.bin/playwright', 'install', 'webkit']);
      console.log(`Browser ${process.argv[3] ?? 'all'}: ${files.length} files`);
      run(['bun', 'test', ...files]);
      break;
    }
    case 'unit':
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
      break;
    case 'integration': {
      const shard = process.argv[3];
      const files = integrationFiles(shard);
      console.log(`Integration ${shard ?? 'all'}: ${files.length} files`);
      run(['bun', 'test', '--preload', './tests/coverage.preload.ts', ...files], {
        env: { OVH_COVERAGE_FILE: `coverage/integration${shard ? '-' + shard : ''}.json` },
      });
      break;
    }
    case 'coverage':
      await verifyCoverage(process.argv[3] === 'sharded');
      run(['gitleaks', 'dir', 'coverage', '--no-banner', '--redact', '--config', '.gitleaks.toml']);
      break;
  }
}
