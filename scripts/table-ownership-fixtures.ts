import { rejects, run } from './run';

export function tableOwnershipFixtures(): number {
  const base = 'tests/fixtures/table-ownership/';
  const invalid = [
    ['foreign-insert', 'events'],
    ['foreign-update', 'events'],
    ['alias', 'events'],
    ['foreign-delete', 'events'],
    ['quoted', 'events'],
    ['multiple', 'events'],
    ['dynamic', '__dynamic__'],
    ['loop-foreign', 'events'],
    ['unknown', 'forgotten'],
    ['unowned-schema', 'forgotten'],
    ['concat', 'events'],
    ['replace', 'events'],
  ];
  for (const [fixture, table] of invalid)
    rejects(['bun', 'scripts/table-ownership.ts', base + fixture], `cannot write ${table}`);
  // A table with one writing file takes no second one, also inside its own domain.
  rejects(
    ['bun', 'scripts/table-ownership.ts', base + 'second-writer'],
    'only inbox/read-state.ts writes inbox_read_preferences',
  );
  // A map of its own: every listed table needs a schema step, and one that has it passes.
  run(['bun', 'scripts/table-ownership.ts', base + 'leftover', base + 'leftover/kept.json'], {
    quiet: true,
  });
  rejects(
    ['bun', 'scripts/table-ownership.ts', base + 'leftover', base + 'leftover/ownership.json'],
    'notes lists removed_table, which no schema step creates',
  );
  const allowed = ['own', 'read', 'composition', 'schema', 'loop-own'];
  for (const fixture of allowed)
    run(['bun', 'scripts/table-ownership.ts', base + fixture], { quiet: true });
  return invalid.length + allowed.length + 3;
}
if (import.meta.main) console.log(`${tableOwnershipFixtures()} table ownership fixtures passed`);
