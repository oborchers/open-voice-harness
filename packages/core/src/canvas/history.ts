import type { CanvasItemId, DatabasePort } from '../contracts';
import type { Rect } from './grid';
import type { Author, Change } from './log';

/** One command of the log, as undo and redo read it. */
export interface Logged {
  seq: number;
  author: Author;
  action: string;
  input: { restore?: true; undid?: number[] };
  changes: Change[];
}

/** Commands that arranged something themselves: no arrival and no step through the history. */
const arranging = "action NOT IN ('receive','undo','redo') AND changes<>'[]'";
const columns = 'seq,author,action,input,changes';

type Row = Record<'author' | 'action' | 'input' | 'changes', string> & { seq: number };

const logged = (row: Row): Logged => ({
  seq: row.seq,
  author: JSON.parse(row.author) as Author,
  action: row.action,
  input: JSON.parse(row.input) as Logged['input'],
  changes: JSON.parse(row.changes) as Change[],
});

/** The commands after a sequence that still stand, oldest first. */
export function standing(db: DatabasePort, folder: string, after: number): Logged[] {
  const rows = db
    .query(
      `SELECT ${columns} FROM canvas_commands
      WHERE folder=? AND seq>? AND undone_by IS NULL AND ${arranging} ORDER BY seq`,
    )
    .all(folder, after) as Row[];
  return rows.map(logged);
}

/** The latest command that still stands, of one author or of anyone. */
export function lastStanding(db: DatabasePort, folder: string, by?: string): number | undefined {
  const row = db
    .query(
      `SELECT seq FROM canvas_commands WHERE folder=?1 AND undone_by IS NULL AND ${arranging}
        AND (?2 IS NULL OR json_extract(author,'$.name')=?2) ORDER BY seq DESC LIMIT 1`,
    )
    .get(folder, by ?? null) as { seq: number } | null;
  return row?.seq;
}

/**
 * The latest undo that can be redone: nothing was arranged since. One that changed nothing counts
 * too, or redo would reach past it to an older undo.
 */
export function redoable(db: DatabasePort, folder: string): Logged | undefined {
  const row = db
    .query(
      `SELECT ${columns} FROM canvas_commands u
      WHERE folder=?1 AND action='undo' AND undone_by IS NULL
        AND NOT EXISTS (SELECT 1 FROM canvas_commands
          WHERE folder=?1 AND seq>u.seq AND ${arranging})
      ORDER BY seq DESC LIMIT 1`,
    )
    .get(folder) as Row | null;
  return row ? logged(row) : undefined;
}

/** Marks commands as taken back by another one, or with null as standing again. */
export function markUndone(db: DatabasePort, seqs: readonly number[], by: number | null): void {
  db.query(
    'UPDATE canvas_commands SET undone_by=? WHERE seq IN (SELECT value FROM json_each(?))',
  ).run(by, JSON.stringify(seqs));
}

/** Takes every trace of an item out of the log, so that nothing can bring it back. */
export function forgetItem(db: DatabasePort, folder: string, id: CanvasItemId): void {
  db.query(
    `UPDATE canvas_commands SET changes=(SELECT json_group_array(json(value))
        FROM json_each(changes) WHERE json_extract(value,'$.item')<>?2)
      WHERE folder=?1 AND instr(changes,?2)>0`,
  ).run(folder, id);
  db.query(
    `UPDATE canvas_commands SET input=json_remove(input,'$.target','$.ref')
      WHERE folder=? AND json_extract(input,'$.target')=?`,
  ).run(folder, id);
}

const rectKeys = { place: ['x', 'y'], size: ['w', 'h'] } as const;

function shape({ changes }: Logged, id: CanvasItemId) {
  return changes.flatMap(({ item, class: screen, property, from }) => {
    if (item !== id || screen !== 'desk' || (property !== 'place' && property !== 'size'))
      return [];
    return [{ keys: rectKeys[property], from: from as [number, number] }];
  });
}

/** Place and size of a window from before the tiles that it took one after the other. */
export function beforeTiling(
  db: DatabasePort,
  folder: string,
  id: CanvasItemId,
): Partial<Rect> | undefined {
  let found: Partial<Rect> | undefined;
  for (const entry of standing(db, folder, 0).reverse()) {
    const changed = shape(entry, id);
    if (!changed.length) continue;
    const tiled = entry.action === 'tile' && !entry.input.restore;
    // Given back already, or arranged by hand before the first tile.
    if (!tiled && (found || entry.input.restore)) break;
    if (!tiled) continue;
    found ??= {};
    for (const { keys, from } of changed) [found[keys[0]], found[keys[1]]] = from;
  }
  return found;
}
