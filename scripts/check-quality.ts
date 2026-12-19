import { ESLint } from 'eslint';
import { run, runAsync } from './run';
import { checkSizeRatchet } from './size-ratchet';

export async function checkQuality(parallel = false): Promise<void> {
  await checkSizeRatchet();
  const commands: string[][] = [
    [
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
      'tsconfig.core-ports.json',
      'eslint.config.mjs',
      'eslint-platform.mjs',
      'eslint-obsolete-terms.mjs',
      '.dependency-cruiser.cjs',
      '.dependency-cruiser-domain.cjs',
      '.dependency-cruiser-ownership.cjs',
      'knip.json',
      '.prettierrc.json',
      'docs/runtime-contract.md',
    ],
    ['bun', '--bun', 'node_modules/.bin/tsc', '--noEmit'],
    ['bun', 'scripts/check-core-ports.ts'],
    ['bun', 'scripts/table-ownership.ts'],
    ['bun', 'scripts/table-ownership-fixtures.ts'],
    ['bun', '--bun', 'node_modules/.bin/tsc', '--noEmit', '-p', 'apps/web'],
    [
      'bun',
      '--bun',
      'node_modules/.bin/eslint',
      'packages',
      'apps',
      'scripts',
      'tests',
      'examples/offline',
    ],
    [
      'bun',
      '--bun',
      'node_modules/.bin/depcruise',
      'packages',
      'apps',
      '--config',
      '.dependency-cruiser.cjs',
      '--output-type',
      'err',
    ],
  ];
  if (parallel) {
    const results = await Promise.allSettled(commands.map((command) => runAsync(command)));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } else {
    for (const command of commands) run(command);
  }
  if (parallel) return;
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
}
