import type { DatabasePort } from '../contracts';

const kept = 'seq,decision_id,time,kind,revision,value';
/** The number that the log last gave out, also when its newest entries are gone. */
const cursor = (table: string) =>
  `coalesce((SELECT seq FROM sqlite_sequence WHERE name='${table}'),0)`;

/** Stops the step, which rolls it back, unless the log holds every entry and seq as before. */
function compare(db: DatabasePort): void {
  const { lost, moved } = db
    .query(
      `SELECT abs((SELECT count(*) FROM decision_entries_023) - (SELECT count(*) FROM decision_entries))
        + (SELECT count(*) FROM (SELECT ${kept} FROM decision_entries_023
          EXCEPT SELECT ${kept} FROM decision_entries)) AS lost,
        ${cursor('decision_entries_023')} - ${cursor('decision_entries')} AS moved`,
    )
    .get() as { lost: number; moved: number };
  if (lost) throw new Error(`Migration 24 stopped: ${lost} entries of the decision log differ`);
  if (moved) throw new Error('Migration 24 stopped: the cursor of the decision log moved');
}

/**
 * Orders share the log and the cursor of decisions, so `decision_entries` is built again with an
 * entry of either. Recipients are the names that a credential says orders reach through it.
 */
export const migration24 = {
  version: 24,
  sql: `
  CREATE TABLE orders (id TEXT PRIMARY KEY, folder TEXT NOT NULL, state TEXT NOT NULL,
    value TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX orders_folder ON orders(folder,state);
  CREATE TABLE recipients (folder TEXT NOT NULL, principal TEXT NOT NULL, name TEXT NOT NULL,
    area TEXT, label TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(folder,principal,name));
  ALTER TABLE decision_entries RENAME TO decision_entries_023;
  CREATE TABLE decision_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT,
    decision_id TEXT REFERENCES decisions(id) ON DELETE CASCADE,
    order_id TEXT REFERENCES orders(id) ON DELETE CASCADE,
    time TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL,
    CHECK((decision_id IS NULL) <> (order_id IS NULL)));
  INSERT INTO decision_entries(${kept}) SELECT ${kept} FROM decision_entries_023;
  -- A row at the old counter, written and removed again, carries the counter over.
  INSERT INTO orders(id,folder,state,value,created_at,updated_at) VALUES('','','','{}','','');
  INSERT INTO decision_entries(seq,order_id,time,kind,revision,value)
    SELECT seq,'','','',0,'{}' FROM sqlite_sequence WHERE name='decision_entries_023'
      AND seq>(SELECT coalesce(max(seq),0) FROM decision_entries);
  DELETE FROM decision_entries WHERE order_id='';
  DELETE FROM orders WHERE id='';
`,
  data: (db: DatabasePort): void => {
    compare(db);
    db.exec(`DROP TABLE decision_entries_023;
      CREATE INDEX decision_entries_decision ON decision_entries(decision_id,seq);
      CREATE INDEX decision_entries_order ON decision_entries(order_id,seq);`);
  },
};
