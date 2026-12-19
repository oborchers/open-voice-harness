import { rejectsRule, run } from './run';

export function coreStoreBackrefFixtures(): number {
  const base = 'tests/fixtures/core-store-backref/';
  const command = [
    'bun',
    '--bun',
    'node_modules/.bin/depcruise',
    '--config',
    base + 'config.cjs',
    '--output-type',
    'err',
  ];
  for (const kind of ['type', 'value'])
    rejectsRule(
      [...command, base + `packages/core/src/domain/${kind}-backref.ts`],
      'core-store-backref',
    );
  run([...command, base + 'packages/core/src/index.ts'], { quiet: true });
  return 3;
}
