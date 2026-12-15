import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabasePort, Statement } from '@ovh/core/contracts';
import { prepareRuntimeSchema, type RuntimeSchema } from './database-backup';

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
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    const initialized = initialize(port);
    if (path !== ':memory:') chmodSync(path, 0o600);
    db.exec('PRAGMA journal_mode=WAL');
    return initialized;
  } catch (error) {
    db.close();
    throw error;
  }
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
