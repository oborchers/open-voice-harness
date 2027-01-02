/** Upgrades a copy of a runtime database and reports how long it took and what it holds. */
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openState } from '../packages/server/src/bootstrap/tokens';

function summary(path: string) {
  // Not read-only: such a connection cannot open a closed database in write-ahead log mode.
  using db = new Database(path, { create: false, strict: true });
  const one = (sql: string) => db.query(sql).get() as Record<string, number> | null;
  const tables = db
    .query("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all() as { name: string }[];
  return {
    version: one('PRAGMA user_version')!['user_version'],
    eventCursor: one("SELECT seq FROM sqlite_sequence WHERE name='events'")?.['seq'] ?? 0,
    decisionCursor:
      one("SELECT seq FROM sqlite_sequence WHERE name='decision_entries'")?.['seq'] ?? 0,
    retentionFloor: one('SELECT floor FROM retention')?.['floor'],
    rows: Object.fromEntries(
      tables.map(({ name }) => [name, one(`SELECT count(*) AS count FROM "${name}"`)!['count']]),
    ),
  };
}

const [given] = process.argv.slice(2);
if (!given || !existsSync(given))
  throw new Error(
    'Usage: bun scripts/migrate-copy.ts <copy of runtime.sqlite>. It changes the file.',
  );
const path = resolve(given);
const before = summary(path);
const started = performance.now();
openState(path).store.close();
const milliseconds = Math.round(performance.now() - started);
const after = summary(path);
console.log(`Schema ${before.version} to ${after.version} in ${milliseconds} ms, backup included.`);
console.log(`Event cursor ${before.eventCursor} to ${after.eventCursor}.`);
console.log(`Decision log cursor ${before.decisionCursor} to ${after.decisionCursor}.`);
console.log(`Retention floor ${before.retentionFloor} to ${after.retentionFloor}.`);
console.table(
  Object.keys(after.rows).map((table) => ({
    table,
    before: before.rows[table] ?? '-',
    after: after.rows[table],
  })),
);
