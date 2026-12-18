import { rejects, run } from './run';

export function corePortFixtures(): number {
  rejects(
    [
      'bun',
      '--bun',
      'node_modules/.bin/tsc',
      '--noEmit',
      '-p',
      'tests/fixtures/core-ports/tsconfig.json',
    ],
    "Cannot find name 'MissingRecord'",
  );
  return 1;
}

if (import.meta.main) {
  run(['bun', '--bun', 'node_modules/.bin/tsc', '--noEmit', '-p', 'tsconfig.core-ports.json']);
  console.log(`${corePortFixtures()} invalid core port declaration rejected`);
}
