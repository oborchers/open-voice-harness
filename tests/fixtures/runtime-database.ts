import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openState } from '../../packages/server/src/bootstrap/tokens';

/** A new runtime database of this build, open for writing rows as an earlier build left them. */
export function createRuntimeDatabase(path: string): Database {
  openState(path).store.close();
  return new Database(path, { strict: true });
}

/** The database that v0.14.0 created, with one conversation in the folder /tmp/ovh-example. */
export function createReleasedDatabase(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.exec(readFileSync(new URL('runtime-v0.14.0.sql', import.meta.url), 'utf8'));
  return db;
}

export function migrationBackups(path: string): string[] {
  const directory = `${path}.backups`;
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => /^schema-\d+-.*\.sqlite$/.test(name))
    .map((name) => join(directory, name));
}
