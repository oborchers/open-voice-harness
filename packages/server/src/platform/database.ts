import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabasePort, Statement } from '@ovh/core/contracts';
import { prepareRuntimeSchema, type RuntimeSchema } from './database-backup';

const busyTimeoutMs = 5000;

export function openDatabase(path: string): DatabasePort {
  return open(path, (port) => port);
}

export function openRuntimeDatabase<T>(
  path: string,
  schema: RuntimeSchema,
  initialize: (port: DatabasePort) => T,
): T {
  return open(path, (port) => {
    if (path !== ':memory:') prepareRuntimeSchema(path, port, schema);
    return initialize(port);
  });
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
