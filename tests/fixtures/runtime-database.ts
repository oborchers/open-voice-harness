import { Database } from 'bun:sqlite';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { migrations } from '../../packages/core/src/migrations';

export function createRuntimeDatabase(path: string, version: number): Database {
  const db = new Database(path, { strict: true });
  for (const step of migrations.slice(0, version)) {
    db.transaction(() => {
      db.exec(step.sql);
      db.exec(`PRAGMA user_version=${step.version}`);
    }).immediate();
  }
  return db;
}

export function migrationBackups(path: string): string[] {
  const directory = `${path}.backups`;
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => /^schema-\d+-.*\.sqlite$/.test(name))
    .map((name) => join(directory, name));
}
