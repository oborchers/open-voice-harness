import { oldestSchemaVersion, runtimeSchemaVersion } from '@ovh/core';
import { migrations, type Migration } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { openRuntimeDatabase } from '../../packages/server/src/platform/database';

/** Two made-up steps after the baseline, standing in for the schema changes of a later release. */
const steps: readonly Migration[] = [
  {
    version: runtimeSchemaVersion + 1,
    sql: 'CREATE TABLE next_step (value TEXT);',
    // Ends the process inside the step, after its first write and before its commit.
    data: () => {
      if (process.env['OVH_TEST_INTERRUPT_STEP']) process.kill(process.pid, 'SIGKILL');
    },
  },
  { version: runtimeSchemaVersion + 2, sql: 'ALTER TABLE next_step ADD COLUMN note TEXT;' },
];
export const nextVersion = runtimeSchemaVersion + 2;

export function openNextRelease(path: string) {
  return openRuntimeDatabase(
    path,
    {
      version: nextVersion,
      oldest: oldestSchemaVersion,
      initialize: (db, beforeUpgrade) =>
        initializeVersionedSchema(db, [...migrations, ...steps], beforeUpgrade),
    },
    (db) => db,
  );
}

if (import.meta.main) openNextRelease(process.argv[2]!).close();
