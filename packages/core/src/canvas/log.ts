import type { CanvasChange, CanvasClass, CanvasItemId, DatabasePort } from '../contracts';
import { newView, viewOf, type Item, type View } from './items';

/** One property of one item, as it was and as a command left it. Undo reads these. */
export interface Change {
  item: CanvasItemId;
  class?: CanvasClass;
  /** With class bench: the part of a question, else the window of the item itself. */
  part?: string | undefined;
  property:
    'on_canvas' | 'place' | 'size' | 'layer' | 'shelved' | 'folded' | 'pinned' | 'zoom' | 'set';
  from: unknown;
  to: unknown;
  /** The key of the topic that the item was in, empty without one. */
  topic?: string | undefined;
}

/** The authenticated sender together with the name it reports. */
export interface Author {
  principal: string;
  name: string;
  user: boolean;
}

type ViewProperty = Exclude<Change['property'], 'on_canvas' | 'pinned' | 'set'>;
type Pair = [number, number] | null;

interface Access {
  read: (view: View | undefined) => unknown;
  write: (view: View, value: unknown) => void;
}

const viewProperties: Record<ViewProperty, Access> = {
  // A place on the workbench says too that somebody chose it.
  place: {
    read: (view) => (view?.x === undefined ? null : [view.x, view.y, ...(view.hand ? [1] : [])]),
    write: (view, value) => {
      const pair = value as [number, number, 1?] | null;
      if (pair?.[2]) view.hand = true;
      else delete view.hand;
      if (pair) [view.x, view.y] = pair;
      else {
        delete view.x;
        delete view.y;
      }
    },
  },
  size: {
    read: (view) => (view?.w === undefined ? null : [view.w, view.h]),
    write: (view, value) => {
      const pair = value as Pair;
      if (pair) [view.w, view.h] = pair;
      else {
        delete view.w;
        delete view.h;
      }
    },
  },
  layer: {
    read: (view) => view?.z ?? 0,
    write: (view, value) => (view.z = value as number),
  },
  shelved: {
    read: (view) => view?.shelved ?? false,
    write: (view, value) => (view.shelved = value as boolean),
  },
  folded: {
    read: (view) => view?.folded ?? false,
    write: (view, value) => (view.folded = value as boolean),
  },
  zoom: {
    read: (view) => view?.zoom ?? 100,
    write: (view, value) => (view.zoom = value as number),
  },
};

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Key = Pick<Change, 'property' | 'class' | 'part'>;

/** The value that a property of an item has now, in the form of the log. */
export function valueOf(item: Item, { property, class: screen, part }: Key): unknown {
  if (property === 'on_canvas') return item.state;
  if (property === 'pinned') return item.pinned;
  if (property === 'set') return item.set;
  return viewProperties[property].read(part ? item.parts[part] : item.views[screen!]);
}

export function setValue(item: Item, { property, class: screen, part }: Key, value: unknown): void {
  // An item that no command had brought yet was nowhere, so it is gone again.
  if (property === 'on_canvas') item.state = (value ?? 'gone') as Item['state'];
  else if (property === 'pinned') item.pinned = value as boolean;
  else if (property === 'set') item.set = value as string | null;
  else {
    const view = part ? (item.parts[part] ??= newView()) : viewOf(item, screen!);
    viewProperties[property].write(view, value);
  }
}

/** The windows of an item before and after a command: one per screen and one per part. */
function* windows(before: Item | undefined, after: Item) {
  for (const screen of ['desk', 'phone', 'bench'] as const)
    yield { key: { class: screen }, was: before?.views[screen], is: after.views[screen] };
  for (const part of Object.keys({ ...before?.parts, ...after.parts }))
    yield {
      key: { class: 'bench' as const, part },
      was: before?.parts[part],
      is: after.parts[part],
    };
}

/** What differs between an item before and after a command. A new item was nowhere before. */
export function changesOf(before: Item | undefined, after: Item): Change[] {
  const values = [
    { property: 'on_canvas', from: before?.state ?? null, to: after.state },
    { property: 'pinned', from: before?.pinned ?? false, to: after.pinned },
    { property: 'set', from: before?.set ?? null, to: after.set },
  ] as const;
  const changes: Change[] = values
    .filter(({ from, to }) => from !== to)
    .map((change) => ({ item: after.id, ...change }));
  for (const { key, was, is } of windows(before, after))
    for (const [property, { read }] of Object.entries(viewProperties)) {
      const from = read(was);
      const to = read(is);
      if (!same(from, to))
        changes.push({
          item: after.id,
          ...key,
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
  { limit, bench }: { limit: number; bench: boolean },
): CanvasChange[] {
  const rows = db
    .query(
      `SELECT seq,time,author,action,changes FROM canvas_commands
      WHERE folder=? AND seq>? AND changes<>'[]'
        AND (NOT ? OR json_extract(input,'$.class')='bench')
        AND NOT (json_extract(author,'$.principal')=? AND json_extract(author,'$.name')=?)
      ORDER BY seq LIMIT ?`,
    )
    .all(folder, after, Number(bench), principal, name, limit) as Row[];
  return rows.map((row) => ({
    seq: row.seq,
    time: row.time,
    author: (JSON.parse(row.author) as Author).name,
    action: row.action,
    items: [...new Set((JSON.parse(row.changes) as Change[]).map(({ item }) => item))],
  }));
}
