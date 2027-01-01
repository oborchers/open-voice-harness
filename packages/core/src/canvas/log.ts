import type { CanvasChange, CanvasClass, CanvasItemId, DatabasePort } from '../contracts';
import type { Item, View } from './items';

/** One property of one item, as it was and as a command left it. Undo reads these. */
export interface Change {
  item: CanvasItemId;
  class?: CanvasClass;
  property:
    'on_canvas' | 'place' | 'size' | 'layer' | 'shelved' | 'folded' | 'pinned' | 'zoom' | 'set';
  from: unknown;
  to: unknown;
}

/** The authenticated sender together with the name it reports. */
export interface Author {
  principal: string;
  name: string;
  user: boolean;
}

const viewProperties: Record<string, (view: View | undefined) => unknown> = {
  place: (view) => (view?.x === undefined ? null : [view.x, view.y]),
  size: (view) => (view?.w === undefined ? null : [view.w, view.h]),
  layer: (view) => view?.z ?? 0,
  shelved: (view) => view?.shelved ?? false,
  folded: (view) => view?.folded ?? false,
  zoom: (view) => view?.zoom ?? 100,
};

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** What differs between an item before and after a command. A new item starts in the inbox. */
export function changesOf(before: Item | undefined, after: Item): Change[] {
  const old: Pick<Item, 'state' | 'pinned' | 'set' | 'views'> = before ?? {
    state: 'inbox',
    pinned: false,
    set: null,
    views: {},
  };
  const values = [
    { property: 'on_canvas', from: old.state, to: after.state },
    { property: 'pinned', from: old.pinned, to: after.pinned },
    { property: 'set', from: old.set, to: after.set },
  ] as const;
  const changes: Change[] = values
    .filter(({ from, to }) => from !== to)
    .map((change) => ({ item: after.id, ...change }));
  for (const screen of ['desk', 'phone'] as const)
    for (const [property, read] of Object.entries(viewProperties)) {
      const from = read(old.views[screen]);
      const to = read(after.views[screen]);
      if (differs(from, to))
        changes.push({
          item: after.id,
          class: screen,
          property: property as Change['property'],
          from,
          to,
        });
    }
  return changes;
}

export interface Entry {
  time: string;
  author: Author;
  action: string;
  /** The command as given, with the item it was about as `target`. */
  input: object;
  changes: Change[];
}

export function appendCommand(db: DatabasePort, folder: string, entry: Entry): void {
  db.query(
    'INSERT INTO canvas_commands(folder,time,author,action,input,changes) VALUES(?,?,?,?,?,?)',
  ).run(
    folder,
    entry.time,
    JSON.stringify(entry.author),
    entry.action,
    JSON.stringify(entry.input),
    JSON.stringify(entry.changes),
  );
}

export function latestSeq(db: DatabasePort, folder: string): number {
  const row = db
    .query('SELECT coalesce(max(seq),0) AS seq FROM canvas_commands WHERE folder=?')
    .get(folder) as { seq: number };
  return row.seq;
}

/** The item that the user last clicked, opened or changed. */
export function selectedItem(db: DatabasePort, folder: string): CanvasItemId | undefined {
  const row = db
    .query(
      `SELECT json_extract(input,'$.target') AS target FROM canvas_commands
      WHERE folder=? AND json_extract(author,'$.user') AND target IS NOT NULL
      ORDER BY seq DESC LIMIT 1`,
    )
    .get(folder) as { target: CanvasItemId } | null;
  return row?.target;
}

interface Row {
  seq: number;
  time: string;
  author: string;
  action: string;
  changes: string;
}

/** What authors other than this one changed after a sequence, oldest first. */
export function changesByOthers(
  db: DatabasePort,
  folder: string,
  after: number,
  { principal, name }: Author,
  limit: number,
): CanvasChange[] {
  const rows = db
    .query(
      `SELECT seq,time,author,action,changes FROM canvas_commands
      WHERE folder=? AND seq>? AND changes<>'[]'
        AND NOT (json_extract(author,'$.principal')=? AND json_extract(author,'$.name')=?)
      ORDER BY seq LIMIT ?`,
    )
    .all(folder, after, principal, name, limit) as Row[];
  return rows.map((row) => ({
    seq: row.seq,
    time: row.time,
    author: (JSON.parse(row.author) as Author).name,
    action: row.action,
    items: [...new Set((JSON.parse(row.changes) as Change[]).map(({ item }) => item))],
  }));
}
