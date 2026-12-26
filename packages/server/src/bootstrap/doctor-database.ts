import { initializeSchema, oldestSchemaVersion } from '@ovh/core';
import type { DatabasePort } from '@ovh/core/contracts';
import { openDatabase, readDatabase } from '../platform/database';
import { outdatedSchema } from '../platform/outdated-schema';

function schemaSnapshot(db: Pick<DatabasePort, 'query'>) {
  const { user_version: version } = db.query('PRAGMA user_version').get() as {
    user_version: number;
  };
  const objects = db
    .query(
      `
    SELECT 'table ' || name AS description FROM sqlite_schema
    WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_'
    UNION ALL
    SELECT 'index ' || name || ' on ' || tbl_name FROM sqlite_schema WHERE type = 'index'
    UNION ALL
    SELECT 'column ' || tables.name || '.' || columns.name
    FROM sqlite_schema AS tables, pragma_table_xinfo(tables.name) AS columns
    WHERE tables.type = 'table' AND substr(tables.name, 1, 7) <> 'sqlite_'
    ORDER BY description
  `,
    )
    .all() as { description: string }[];
  return { version, objects: new Set(objects.map(({ description }) => description)) };
}

export function databaseCheck(path: string) {
  try {
    const actual = readDatabase(path, schemaSnapshot);
    if (!actual)
      return {
        status: 'INFO' as const,
        message: 'Runtime database does not exist yet. Start OVH to create it.',
      };
    if (actual.version > 0 && actual.version < oldestSchemaVersion)
      return { status: 'FAIL' as const, message: outdatedSchema(actual.version) };
    const reference = expectedSchema();
    const issues = [...reference.objects]
      .filter((object) => !actual.objects.has(object))
      .map((object) => `missing ${object}`);
    if (actual.version !== reference.version)
      issues.unshift(`version ${actual.version}, expected ${reference.version}`);
    if (!issues.length)
      return {
        status: 'OK' as const,
        message: `Runtime database matches schema version ${reference.version}.`,
      };
    return {
      status: 'FAIL' as const,
      message: `Runtime database schema differs: ${issues.join('; ')}. ${databaseFix(actual.version, reference.version)}`,
    };
  } catch {
    return {
      status: 'FAIL' as const,
      message:
        'Could not inspect the runtime database. Check state_path and read permissions, then rerun ovh doctor.',
    };
  }
}

function databaseFix(actual: number, expected: number): string {
  if (actual > expected)
    return 'Upgrade OVH to a version that supports this database, then rerun ovh doctor.';
  if (actual > 0 && actual < expected)
    return 'Start this version of OVH to save a local backup and apply migrations, then rerun ovh doctor.';
  return 'Restore a healthy backup or configure state_path to a new file to start with empty state. Keep the existing database.';
}

function expectedSchema() {
  const db = openDatabase(':memory:');
  try {
    initializeSchema(db);
    return schemaSnapshot(db);
  } finally {
    db.close();
  }
}
