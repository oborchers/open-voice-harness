/** The step that gives the workbench its places keeps every place of the canvas. */
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { migrations } from '../../packages/core/src/migrations';
import { initializeSchema, initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { port } from './helpers';

const before = migrations.filter(({ version }) => version < 23);
const step = migrations.find(({ version }) => version === 23)!;

/** A database as schema 22 left it, with two items and their places. */
function stored() {
  const db = new Database(':memory:', { strict: true });
  initializeVersionedSchema(port(db), before);
  db.exec(`
    INSERT INTO canvas_items(id,folder,ref,number,used_at) VALUES
      ('itm_1','/project','art_1',1,'now'), ('itm_2','/project','art_2',2,'now');
    INSERT INTO canvas_views(item_id,class,x,y,w,h,z,shelved,folded,zoom) VALUES
      ('itm_1','desk',0,0,32,18,1,0,0,100), ('itm_1','phone',NULL,NULL,NULL,NULL,0,0,0,150),
      ('itm_2','desk',32,54,40,20,2,1,1,100);
  `);
  return db;
}

const places = (db: Database) =>
  db
    .query(
      'SELECT item_id,class,x,y,w,h,z,shelved,folded,zoom FROM canvas_views ORDER BY item_id,class',
    )
    .all();
const version = (db: Database) => db.query('PRAGMA user_version').get();

test('schema 22 keeps every place, and a second start changes nothing', () => {
  using db = stored();
  const held = places(db);
  initializeSchema(port(db));
  expect(places(db)).toEqual(held);
  expect(db.query("SELECT count(*) AS n FROM canvas_views WHERE part='' AND hand=0").get()).toEqual(
    { n: held.length },
  );
  const after = db.query('SELECT * FROM canvas_views ORDER BY item_id,class').all();
  initializeSchema(port(db));
  expect(db.query('SELECT * FROM canvas_views ORDER BY item_id,class').all()).toEqual(after);
});

test.each([
  ['a lost place', "DELETE FROM canvas_views WHERE item_id='itm_2';"],
  ['a changed place', "UPDATE canvas_views SET x=1 WHERE item_id='itm_2';"],
])('%s stops the step, which leaves the database as it was', (_, harm) => {
  using db = stored();
  const held = places(db);
  const broken = { ...step, sql: step.sql + harm };
  expect(() => initializeVersionedSchema(port(db), [...before, broken])).toThrow(
    'Migration 23 stopped',
  );
  expect(version(db)).toEqual({ user_version: 22 });
  expect(places(db)).toEqual(held);
});
