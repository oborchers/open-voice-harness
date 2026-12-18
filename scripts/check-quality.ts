import { ESLint } from 'eslint';
import { run } from './run';

export async function checkQuality(): Promise<void> {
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
    for (const message of result.messages.filter(
      (m) => m.ruleId === 'max-lines' && m.severity === 1,
    ))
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
}
