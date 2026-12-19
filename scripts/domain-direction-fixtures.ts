import { rejects, rejectsRule, run } from './run';

export function domainDirectionFixtures(): number {
  const base = 'tests/fixtures/domain-direction/';
  const command = [
    'bun',
    '--bun',
    'node_modules/.bin/depcruise',
    '--config',
    base + 'config.cjs',
    '--output-type',
    'err',
  ];
  const invalid = [
    ['low/up-value.ts', 'domain-direction-low'],
    ['low/up-type.ts', 'domain-direction-low'],
    ['high/peer.ts', 'domain-direction-high'],
    ['legacy-low.ts', 'domain-direction-low'],
    ['high/up-flat.ts', 'domain-direction-high'],
    ['migrations/up.ts', 'domain-direction-schema'],
    ['peer/private-bypass.ts', 'domain-entry-high'],
    ['high/private-down.ts', 'domain-entry-low'],
  ] as const;
  for (const [path, rule] of invalid)
    rejectsRule([...command, base + 'packages/core/src/' + path], rule);
  const allowed = [
    'high/down.ts',
    'high/contract.ts',
    'effect-gate.ts',
    'high/flat.ts',
    'low/private-down.ts',
    'migrations/008.ts',
  ];
  run([...command, ...allowed.map((path) => base + 'packages/core/src/' + path)], {
    quiet: true,
  });
  for (const [mode, marker] of [
    ['unassigned', 'forgotten.ts has 0 assignments'],
    ['unknown-folder', 'unknown has 0 assignments'],
    ['overlap', 'low/nested has 2 assignments'],
  ])
    rejects(['bun', base + 'check-ownership.cjs', mode!], marker!);
  run(['bun', base + 'check-ownership.cjs', 'mixed'], { quiet: true });
  rejectsRule(
    [
      'bun',
      '--bun',
      'node_modules/.bin/depcruise',
      base + 'cycle',
      '--config',
      base + 'cycle.cjs',
      '--output-type',
      'err',
    ],
    'no-cycles',
  );
  return invalid.length + allowed.length + 5;
}

if (import.meta.main) console.log(`${domainDirectionFixtures()} domain direction fixtures passed`);
