import { Database } from 'bun:sqlite';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { DatabasePort, Statement } from '@ovh/core/contracts';
import { prepareRuntimeSchema, type RuntimeSchema } from './database-backup';
import { outdatedSchema } from './outdated-schema';

const busyTimeoutMs = 5000;

export function openDatabase(path: string): DatabasePort {
  return open(path, (port) => port);
}

export function openRuntimeDatabase<T>(
  path: string,
  schema: RuntimeSchema,
  initialize: (port: DatabasePort) => T,
): T {
  // Opening a database for writing folds its log into the file, so reject an old one before that.
  const stored = path === ':memory:' ? undefined : storedSchemaVersion(path);
  if (stored !== undefined && stored > 0 && stored < schema.oldest)
    throw new Error(outdatedSchema(stored));
  return open(path, (port) => {
    if (path !== ':memory:') prepareRuntimeSchema(path, port, schema);
    return initialize(port);
  });
}

/** Reads user_version without writing to the database or to its write-ahead log. */
function storedSchemaVersion(path: string): number | undefined {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const file = realpathSync(path);
  // Without a log the file header is current, and a read-only connection may not open the file.
  if (!statSync(`${file}-wal`, { throwIfNoEntry: false })?.size) return headerSchemaVersion(file);
  const db = new Database(file, { readonly: true, strict: true });
  try {
    db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
    return (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

function headerSchemaVersion(path: string): number | undefined {
  const header = Buffer.alloc(64);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (header.toString('latin1', 0, 16) !== 'SQLite format 3\0') return;
  return header.readInt32BE(60);
}

function open<T>(path: string, initialize: (port: DatabasePort) => T): T {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  const port = databasePort(db);
  try {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=${busyTimeoutMs};`);
    const initialized = initialize(port);
    if (path !== ':memory:') chmodSync(path, 0o600);
    enableWal(db);
    return initialized;
  } catch (error) {
    db.close();
    throw error;
  }
}

// Upgrading a read lock to switch journals can return SQLITE_BUSY without
// calling SQLite's busy handler. Retry only that statement, within its timeout.
function enableWal(db: Database): void {
  const deadline = performance.now() + busyTimeoutMs;
  let retried = false;
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode=WAL');
      break;
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) throw error;
      Bun.sleepSync(Math.min(10, remaining));
      db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(deadline - performance.now()))}`);
      retried = true;
    }
  }
  if (retried) db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`);
}

export function readDatabase<T>(
  path: string,
  read: (db: Pick<DatabasePort, 'query'>) => T,
): T | undefined {
  if (!statSync(path, { throwIfNoEntry: false })) return;
  const db = new Database(path, { readonly: true, strict: true });
  try {
    return db.transaction(() => read(databasePort(db))).deferred();
  } finally {
    db.close();
  }
}

/** A separate WAL reader keeps one snapshot while a report yields to the runtime. */
export async function readDatabaseSnapshot<T>(
  path: string,
  read: (db: Pick<DatabasePort, 'query'>) => Promise<T>,
): Promise<T> {
  const db = new Database(path, { readonly: true, strict: true });
  try {
    db.exec('BEGIN DEFERRED');
    return await read(databasePort(db));
  } finally {
    db.close();
  }
}

function databasePort(db: Database): DatabasePort {
  return {
    exec: (sql) => db.exec(sql),
    query(sql): Statement {
      const statement = db.query(sql);
      return {
        run: (...values) => {
          statement.run(...values);
        },
        get: (...values) => statement.get(...values),
        all: (...values) => statement.all(...values),
      };
    },
    transaction: (work) => db.transaction(work).immediate(),
    close: () => db.close(),
  };
}
