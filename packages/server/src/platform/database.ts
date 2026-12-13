import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabasePort, Statement } from '@ovh/core/contracts';

export function openDatabase(path: string): DatabasePort;
export function openDatabase<T>(path: string, initialize: (port: DatabasePort) => T): T;
export function openDatabase<T>(
  path: string,
  initialize?: (port: DatabasePort) => T,
): DatabasePort | T {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true, strict: true });
  const port: DatabasePort = {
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
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    const initialized = initialize ? initialize(port) : port;
    if (path !== ':memory:') chmodSync(path, 0o600);
    db.exec('PRAGMA journal_mode=WAL');
    return initialized;
  } catch (error) {
    db.close();
    throw error;
  }
}
