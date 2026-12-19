import { rejectsRule, run } from './run';

export function kernelIndependentFixtures(): number {
  const base = 'tests/fixtures/kernel-independent/';
  const command = [
    'bun',
    '--bun',
    'node_modules/.bin/depcruise',
    '--config',
    base + 'config.cjs',
    '--output-type',
    'err',
  ];
  for (const path of ['kernel/value-domain.ts', 'kernel/type-domain.ts', 'envelope.ts'])
    rejectsRule([...command, base + 'packages/core/src/' + path], 'kernel-independent');
  run([...command, base + 'packages/core/src/kernel/allowed.ts'], { quiet: true });
  return 4;
}
