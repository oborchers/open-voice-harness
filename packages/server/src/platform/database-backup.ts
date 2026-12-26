import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabasePort } from '@ovh/core/contracts';

export interface RuntimeSchema {
  version: number;
  /** A database below this version is rejected instead of upgraded. */
  oldest: number;
  initialize(db: DatabasePort, beforeUpgrade?: (version: number) => void): void;
}

function schemaVersion(db: DatabasePort): number {
  return (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
}

export function prepareRuntimeSchema(path: string, db: DatabasePort, schema: RuntimeSchema): void {
  let version = schemaVersion(db);
  if (version === 0) {
    // Keep an empty database at version 0 until it is fully initialized, so a
    // concurrent opener cannot mistake a fresh install for an existing one.
    version = db.transaction(() => {
      const current = schemaVersion(db);
      if (current === 0) schema.initialize(db);
      return current;
    });
  }
  if (version <= 0 || version >= schema.version) return;

  const source = realpathSync(path);
  const directory = `${source}.backups`;
  // Serialize upgrades across the commits of individual migrations. SQLite
  // releases this lock if the process exits, including after an interruption.
  const lock = backupOperation(directory, () => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const connection = new Database(join(directory, '.migration-lock'), { create: true });
    try {
      connection.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  });
  try {
    schema.initialize(db, (current) =>
      backupOperation(directory, () => save(source, directory, current)),
    );
  } finally {
    lock.close();
  }
}

function backupOperation<T>(directory: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new Error(
      `Cannot prepare a backup in ${directory}: ${(error as Error).message}. ` +
        'Ensure this location is writable and has free space, then retry. If another upgrade is running, wait for it to finish.',
      { cause: error },
    );
  }
}

function save(path: string, directory: string, version: number): void {
  const id = randomUUID();
  const stage = mkdtempSync(join(directory, '.partial-'));
  const temporary = join(stage, 'snapshot.sqlite');
  const destination = join(directory, `schema-${version}-${Date.now()}-${id}.sqlite`);
  try {
    // The migration connection holds a write reservation. A separate reader
    // can build a self-contained snapshot that includes committed WAL pages.
    const source = new Database(path, { readonly: true, strict: true });
    try {
      source.query('VACUUM INTO ?').run(temporary);
    } finally {
      source.close();
    }
    chmodSync(temporary, 0o600);
    sync(temporary);
    renameSync(temporary, destination);
    sync(directory);
    sync(dirname(directory));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function sync(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
