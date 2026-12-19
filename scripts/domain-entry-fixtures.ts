import { rejectsRule, run } from './run';

export function domainEntryFixtures(): number {
  const base = 'tests/fixtures/domain-entry/';
  const command = [
    'bun',
    '--bun',
    'node_modules/.bin/depcruise',
    '--config',
    base + 'config.cjs',
    '--output-type',
    'err',
  ];
  rejectsRule(
    [...command, base + 'packages/core/src/conversation/bypass.ts'],
    'domain-entry-billing',
  );
  rejectsRule([...command, base + 'packages/core/src/store.ts'], 'domain-entry-billing');
  run(
    [
      ...command,
      ...['conversation/allowed.ts', 'composition.ts', 'billing/local.ts'].map(
        (path) => base + 'packages/core/src/' + path,
      ),
    ],
    { quiet: true },
  );
  return 5;
}
