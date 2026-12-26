import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { Store } from '@ovh/core';
import type { Clock, DatabasePort } from '@ovh/core/contracts';

export const digest = { hash: (text: string) => createHash('sha256').update(text).digest('hex') };
export const clock: Clock = { now: () => '2026-12-10T12:00:00.000Z' };
export function database(path = ':memory:'): DatabasePort {
  const db = new Database(path, { strict: true });
  db.exec('PRAGMA foreign_keys=ON');
  return port(db);
}
export function port(db: Database): DatabasePort {
  return {
    exec: (sql) => db.exec(sql),
    query: (sql) => {
      const q = db.query(sql);
      return {
        run: (...values) => {
          q.run(...values);
        },
        get: (...values) => q.get(...values),
        all: (...values) => q.all(...values),
      };
    },
    transaction: (fn) => db.transaction(fn)(),
    close: () => db.close(),
  };
}
export function harness(db = database(), time: Clock = clock) {
  let next = 0;
  const ids = { next: (prefix: string) => `${prefix}_${(++next).toString().padStart(26, '0')}` };
  return { store: new Store(db, time, ids, { digest }), ids, db };
}
