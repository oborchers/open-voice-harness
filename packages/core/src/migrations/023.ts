import type { DatabasePort } from '../contracts';

const kept = 'item_id,class,x,y,w,h,z,shelved,folded,zoom';

/** Stops the step, which rolls it back, unless every place is in the new table as it was. */
function compare(db: DatabasePort): void {
  const { lost } = db
    .query(
      `SELECT abs((SELECT count(*) FROM canvas_views_022) - (SELECT count(*) FROM canvas_views))
        + (SELECT count(*) FROM (SELECT ${kept} FROM canvas_views_022
          EXCEPT SELECT ${kept} FROM canvas_views)) AS lost`,
    )
    .get() as { lost: number };
  if (lost) throw new Error(`Migration 23 stopped: ${lost} places of the canvas differ`);
}

/**
 * The workbench is a third surface beside desk and phone, where a question lies with its parts.
 * `canvas_views` is built again for that; `hand` marks a window that somebody placed there.
 */
export const migration23 = {
  version: 23,
  sql: `
  ALTER TABLE canvas_views RENAME TO canvas_views_022;
  CREATE TABLE canvas_views (item_id TEXT NOT NULL REFERENCES canvas_items(id) ON DELETE CASCADE,
    class TEXT NOT NULL CHECK(class IN ('desk','phone','bench')), part TEXT NOT NULL DEFAULT '',
    x INTEGER, y INTEGER, w INTEGER, h INTEGER, z INTEGER NOT NULL DEFAULT 0,
    shelved INTEGER NOT NULL DEFAULT 0, folded INTEGER NOT NULL DEFAULT 0,
    zoom INTEGER NOT NULL DEFAULT 100, hand INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(item_id,class,part));
  INSERT INTO canvas_views(${kept}) SELECT ${kept} FROM canvas_views_022;
`,
  data: (db: DatabasePort): void => {
    compare(db);
    db.exec('DROP TABLE canvas_views_022');
  },
};
