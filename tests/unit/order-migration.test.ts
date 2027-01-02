/** The step that gives orders their place in the decision log keeps every entry and the cursor. */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { migrations } from '../../packages/core/src/migrations';
import { initializeSchema, initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { port } from './helpers';

const before = migrations.filter(({ version }) => version < 24);
const step = migrations.find(({ version }) => version === 24)!;

/** A database as schema 23 left it, with a log whose newest entry is gone again. */
function stored() {
  const db = new Database(':memory:', { strict: true });
  initializeVersionedSchema(port(db), before);
  db.exec(`
    INSERT INTO decisions(id,folder,key,sender,state,revision,value,created_at,updated_at)
      VALUES('dec_1','/project','a','desk','open',1,'{}','now','now');
    INSERT INTO decision_entries(decision_id,time,kind,revision,value) VALUES
      ('dec_1','now','answer',1,'{"read":true}'), ('dec_1','now','done',1,'{}'),
      ('dec_1','now','later',1,'{}');
    DELETE FROM decision_entries WHERE seq=3;
  `);
  return db;
}

const log = (db: Database) =>
  db
    .query('SELECT seq,decision_id,time,kind,revision,value FROM decision_entries ORDER BY seq')
    .all();
const cursor = (db: Database) =>
  db.query("SELECT seq FROM sqlite_sequence WHERE name='decision_entries'").get();
const version = (db: Database) => db.query('PRAGMA user_version').get();

test('schema 23 keeps every entry and gives the next seq after the last one ever used', () => {
  using db = stored();
  const held = log(db);
  initializeSchema(port(db));
  expect(version(db)).toEqual({ user_version: 24 });
  expect(log(db)).toEqual(held);
  expect(cursor(db)).toEqual({ seq: 3 });
  db.exec(
    "INSERT INTO decision_entries(decision_id,time,kind,revision,value) VALUES('dec_1','now','done',1,'{}')",
  );
  expect(log(db).at(-1)).toMatchObject({ seq: 4 });
  initializeSchema(port(db));
  expect(cursor(db)).toEqual({ seq: 4 });
});

test('an entry belongs to a decision or an order, not to both or neither', () => {
  using db = stored();
  initializeSchema(port(db));
  const add = (columns: string) => () =>
    db.exec(
      `INSERT INTO decision_entries(decision_id,order_id,time,kind,revision,value) VALUES(${columns},'now','done',1,'{}')`,
    );
  expect(add('NULL,NULL')).toThrow('CHECK');
  expect(add("'dec_1','ord_1'")).toThrow();
});

test.each([
  ['a lost entry', 'DELETE FROM decision_entries WHERE seq=2;', 'entries of the decision log'],
  ['a changed entry', "UPDATE decision_entries SET value='{}' WHERE seq=1;", 'entries of the'],
  [
    'a moved cursor',
    "UPDATE sqlite_sequence SET seq=2 WHERE name='decision_entries';",
    'cursor of the decision log moved',
  ],
])('%s stops the step, which leaves the database as it was', (_, harm, message) => {
  using db = stored();
  const held = log(db);
  const broken = { ...step, sql: step.sql + harm };
  expect(() => initializeVersionedSchema(port(db), [...before, broken])).toThrow(
    `Migration 24 stopped`,
  );
  expect(() => initializeVersionedSchema(port(db), [...before, broken])).toThrow(message);
  expect(version(db)).toEqual({ user_version: 23 });
  expect(log(db)).toEqual(held);
});
