import type { CanvasItemId, DatabasePort } from '../contracts';
import type { Assignment } from './filing';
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

/**
 * Commands that arranged or filed something themselves: no arrival, no change of topic and no step
 * through the history. A correction changes no property of an item, so its changes are empty.
 */
const arranging =
  "action NOT IN ('receive','topic','undo','redo') AND (changes<>'[]' OR action='assign')";
const columns = 'seq,author,action,input,changes';

/** The workbench has a history of its own beside that of the canvas, so each takes back its own. */
const onSurface = "(coalesce(json_extract(input,'$.class'),'desk')='bench')=?";

type Row = Record<'author' | 'action' | 'input' | 'changes', string> & { seq: number };

const logged = (row: Row): Logged => ({
  seq: row.seq,
  author: JSON.parse(row.author) as Author,
  action: row.action,
  input: JSON.parse(row.input) as Logged['input'],
  changes: JSON.parse(row.changes) as Change[],
});

/** Which log of a folder: that of the workbench or that of the canvas. */
export interface History {
  folder: string;
  bench: boolean;
}

/** The commands after a sequence that still stand, oldest first. */
export function standing(db: DatabasePort, { folder, bench }: History, after: number): Logged[] {
  const rows = db
    .query(
      `SELECT ${columns} FROM canvas_commands
      WHERE folder=? AND seq>? AND undone_by IS NULL AND ${arranging} AND ${onSurface}
      ORDER BY seq`,
    )
    .all(folder, after, Number(bench)) as Row[];
  return rows.map(logged);
}

/** The latest command that still stands, of one author or of anyone. */
export function lastStanding(
  db: DatabasePort,
  { folder, bench }: History,
  by?: string,
): number | undefined {
  const row = db
    .query(
      `SELECT seq FROM canvas_commands WHERE folder=? AND undone_by IS NULL AND ${arranging}
        AND ${onSurface} AND json_extract(author,'$.name')=coalesce(?,json_extract(author,'$.name'))
      ORDER BY seq DESC LIMIT 1`,
    )
    .get(folder, Number(bench), by ?? null) as { seq: number } | null;
  return row?.seq;
}

/**
 * The latest undo that can be redone: nothing was arranged since. One that changed nothing counts
 * too, or redo would reach past it to an older undo.
 */
export function redoable(db: DatabasePort, { folder, bench }: History): Logged | undefined {
  const row = db
    .query(
      `SELECT ${columns} FROM canvas_commands u
      WHERE folder=?1 AND action='undo' AND undone_by IS NULL AND ${onSurface.replace('?', '?2')}
        AND NOT EXISTS (SELECT 1 FROM canvas_commands
          WHERE folder=?1 AND seq>u.seq AND ${arranging} AND ${onSurface.replace('?', '?2')})
      ORDER BY seq DESC LIMIT 1`,
    )
    .get(folder, Number(bench)) as Row | null;
  return row ? logged(row) : undefined;
}

/** The corrections that stand, oldest first, each with whether the user gave it. */
export function assignments(db: DatabasePort, folder: string) {
  const rows = db
    .query(
      `SELECT json_extract(author,'$.user') AS user, json_extract(input,'$.rule') AS rule
      FROM canvas_commands WHERE folder=? AND action='assign' AND undone_by IS NULL ORDER BY seq`,
    )
    .all(folder) as { user: number; rule: string }[];
  return rows.map(({ user, rule }) => ({ rule: JSON.parse(rule) as Assignment, user: !!user }));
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

/** A window of an item: on the desk, or with a part on the workbench, '' for the item itself. */
export interface Window {
  id: CanvasItemId;
  part?: string | undefined;
}

const ofWindow = ({ id, part }: Window, change: Change) =>
  change.item === id &&
  change.class === (part === undefined ? 'desk' : 'bench') &&
  (change.part ?? '') === (part ?? '');

function shape({ changes }: Logged, window: Window) {
  return changes.flatMap((change) => {
    const { property, from } = change;
    if (!ofWindow(window, change) || (property !== 'place' && property !== 'size')) return [];
    return [{ keys: rectKeys[property], from: from as [number, number] }];
  });
}

/** What changed a window, by command or by itself, newest first. */
function changesTo(db: DatabasePort, folder: string, id: CanvasItemId): Logged[] {
  const rows = db
    .query(
      `SELECT ${columns} FROM canvas_commands WHERE folder=? AND undone_by IS NULL
        AND action NOT IN ('undo','redo') AND instr(changes,?)>0 ORDER BY seq DESC`,
    )
    .all(folder, id) as Row[];
  return rows.map(logged);
}

/** Place and size from before the tiles that a window took one after the other. */
function fromBeforeTiles(entries: readonly Logged[], window: Window) {
  let found: Partial<Rect> | undefined;
  for (const entry of entries) {
    const changed = shape(entry, window);
    if (!changed.length) continue;
    const tiled = entry.action === 'tile' && !entry.input.restore;
    // Given back already, or arranged otherwise before the first tile.
    if (!tiled && (found || entry.input.restore)) break;
    if (!tiled) continue;
    found ??= {};
    for (const { keys, from } of changed) [found[keys[0]], found[keys[1]]] = from;
  }
  return found;
}

/** The changes since the window came into the topic that it is in now, and those from before. */
function byTopic(db: DatabasePort, folder: string, { id, part }: Window) {
  const all = changesTo(db, folder, id);
  // The workbench has no topics, so a window keeps its history there.
  const switched = part === undefined ? all.findIndex((entry) => entry.action === 'topic') : -1;
  const here = switched < 0 ? all : all.slice(0, switched);
  return { here, earlier: all.slice(here.length) };
}

/**
 * Place and size of a window from before its tiles. `foreign` says that they are from another
 * stay in a topic than the one now.
 */
export function beforeTiling(db: DatabasePort, folder: string, window: Window) {
  const { here, earlier } = byTopic(db, folder, window);
  const own = fromBeforeTiles(here, window);
  const place = own ?? fromBeforeTiles(earlier, window);
  return place && { place, foreign: !own };
}

/** The row that a window stood in before its tiles, if the last change of its place was one. */
export function tiledRow(db: DatabasePort, folder: string, id: CanvasItemId) {
  const { here } = byTopic(db, folder, { id });
  const latest = here.find((entry) => shape(entry, { id }).length);
  if (latest?.action !== 'tile' || latest.input.restore) return;
  return fromBeforeTiles(here, { id })?.y;
}

/** The topic that the log last saw an item in, or with a property that of its last change. */
export function loggedTopic(
  db: DatabasePort,
  folder: string,
  id: CanvasItemId,
  property: Change['property'] | null = null,
): string | undefined {
  const row = db
    .query(
      `SELECT json_extract(c.value,'$.topic') AS topic
      FROM canvas_commands m, json_each(m.changes) c
      WHERE m.folder=?1 AND instr(m.changes,?2)>0 AND json_extract(c.value,'$.item')=?2
        AND json_type(c.value,'$.topic')='text'
        AND (?3 IS NULL OR json_extract(c.value,'$.property')=?3)
      ORDER BY m.seq DESC LIMIT 1`,
    )
    .get(folder, id, property) as { topic: string } | null;
  return row?.topic;
}

/** Who moved an item to another topic last. */
export function topicMover(db: DatabasePort, folder: string, id: CanvasItemId): string {
  const row = db
    .query(
      `SELECT json_extract(author,'$.name') AS name FROM canvas_commands
      WHERE folder=? AND action='topic' AND instr(changes,?)>0 ORDER BY seq DESC LIMIT 1`,
    )
    .get(folder, id) as { name: string } | null;
  return row?.name ?? 'someone else';
}

/** Notes a topic in every change that has none. Without anything to note, nothing is written. */
export function noteTopics(
  db: DatabasePort,
  folder: string,
  topicOf: (id: CanvasItemId) => string,
): void {
  const rows = db
    .query(
      `SELECT seq,changes FROM canvas_commands WHERE folder=? AND EXISTS
        (SELECT 1 FROM json_each(changes) WHERE json_type(value,'$.topic') IS NULL)`,
    )
    .all(folder) as { seq: number; changes: string }[];
  for (const { seq, changes } of rows) {
    const noted = (JSON.parse(changes) as Change[]).map((change) => ({
      ...change,
      topic: change.topic ?? topicOf(change.item),
    }));
    db.query('UPDATE canvas_commands SET changes=? WHERE seq=?').run(JSON.stringify(noted), seq);
  }
}
