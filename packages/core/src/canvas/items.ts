import type { CanvasClass, CanvasItemId, DatabasePort } from '../contracts';
import type { Rect } from './grid';

export interface View {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  z: number;
  shelved: boolean;
  folded: boolean;
  zoom: number;
  /** On the workbench: somebody placed or sized the window, so it never moves by itself. */
  hand?: boolean | undefined;
}

/** An item in the inbox waits for a place. A gone one left the canvas for good. */
export interface Item {
  id: CanvasItemId;
  ref: string;
  number: number | null;
  state: 'inbox' | 'canvas' | 'gone';
  pinned: boolean;
  set: string | null;
  usedAt: string;
  views: Partial<Record<CanvasClass, View>>;
  /** The windows on the workbench of what a question rests on, by part. */
  parts: Record<string, View>;
}

/** The place and size of an item on a screen, if it has one. */
export function rectOf(item: Item, screen: CanvasClass): Rect | undefined {
  const view = item.views[screen];
  if (view?.x === undefined) return;
  return { x: view.x, y: view.y!, w: view.w!, h: view.h! };
}

export const newView = (): View => ({ z: 0, shelved: false, folded: false, zoom: 100 });
export const viewOf = (item: Item, screen: CanvasClass): View => (item.views[screen] ??= newView());

interface ItemRow {
  id: CanvasItemId;
  ref: string;
  number: number | null;
  on_canvas: number;
  pinned: number;
  set_name: string | null;
  used_at: string;
  released_at: string | null;
}
interface ViewRow {
  item_id: CanvasItemId;
  class: CanvasClass;
  part: string;
  hand: number;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  z: number;
  shelved: number;
  folded: number;
  zoom: number;
}

function viewFrom({ x, y, w, h, z, shelved, folded, zoom, hand }: ViewRow): View {
  const place = x === null ? {} : { x, y: y!, w: w!, h: h! };
  return { ...place, z, shelved: !!shelved, folded: !!folded, zoom, ...(hand && { hand: true }) };
}

function itemFrom(row: ItemRow, rows: readonly ViewRow[]): Item {
  const views = rows.filter((view) => view.item_id === row.id);
  return {
    id: row.id,
    ref: row.ref,
    number: row.number,
    state: row.released_at === null ? (row.on_canvas ? 'canvas' : 'inbox') : 'gone',
    pinned: !!row.pinned,
    set: row.set_name,
    usedAt: row.used_at,
    views: Object.fromEntries(
      views.filter(({ part }) => !part).map((view) => [view.class, viewFrom(view)]),
    ),
    parts: Object.fromEntries(
      views.filter(({ part }) => part).map((view) => [view.part, viewFrom(view)]),
    ),
  };
}

/** Every item of the folder that is not gone, with its views. */
export function loadItems(db: DatabasePort, folder: string): Item[] {
  const views = db
    .query(
      `SELECT v.* FROM canvas_views v JOIN canvas_items i ON i.id=v.item_id
      WHERE i.folder=? AND i.released_at IS NULL`,
    )
    .all(folder) as ViewRow[];
  const items = db
    .query('SELECT * FROM canvas_items WHERE folder=? AND released_at IS NULL ORDER BY number,id')
    .all(folder) as ItemRow[];
  return items.map((row) => itemFrom(row, views));
}

/** Items that left the canvas, which undo and redo may bring back. */
export function loadGone(db: DatabasePort, folder: string, ids: readonly string[]): Item[] {
  const list = JSON.stringify(ids);
  const views = db
    .query('SELECT * FROM canvas_views WHERE item_id IN (SELECT value FROM json_each(?))')
    .all(list) as ViewRow[];
  const items = db
    .query(
      `SELECT * FROM canvas_items WHERE folder=? AND released_at IS NOT NULL
        AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(folder, list) as ItemRow[];
  return items.map((row) => itemFrom(row, views));
}

export function itemNumber(db: DatabasePort, folder: string, ref: string): number | undefined {
  const found = db
    .query('SELECT number FROM canvas_items WHERE folder=? AND ref=? AND released_at IS NULL')
    .get(folder, ref) as { number: number | null } | null;
  return found?.number ?? undefined;
}

/** Points the item of one reference at another, which keeps its number and place. */
export function renameItem(db: DatabasePort, folder: string, from: string, to: string): void {
  db.query('UPDATE canvas_items SET ref=?3 WHERE folder=?1 AND ref=?2 AND released_at IS NULL').run(
    folder,
    from,
    to,
  );
}

/** Releases everything that names a reference. Says which items were still there. */
export function releaseItems(db: DatabasePort, folder: string, ref: string, now: string) {
  const found = db
    .query('SELECT id, released_at IS NULL AS live FROM canvas_items WHERE folder=? AND ref=?')
    .all(folder, ref) as { id: CanvasItemId; live: number }[];
  db.query(
    'UPDATE canvas_items SET released_at=coalesce(released_at,?3) WHERE folder=?1 AND ref=?2',
  ).run(folder, ref, now);
  return found;
}

export function saveItem(db: DatabasePort, folder: string, item: Item, now: string): void {
  const onCanvas = item.state === 'canvas' ? 1 : 0;
  const released = item.state === 'gone' ? now : null;
  db.query(
    `INSERT INTO canvas_items(id,folder,ref,number,on_canvas,pinned,set_name,used_at,opened_at,released_at)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,iif(?5,?9,NULL),?10)
    ON CONFLICT(id) DO UPDATE SET number=?4, on_canvas=?5, pinned=?6, set_name=?7, used_at=?8,
      opened_at=coalesce(opened_at,iif(?5,?9,NULL)), released_at=?10`,
  ).run(
    item.id,
    folder,
    item.ref,
    item.number,
    onCanvas,
    item.pinned ? 1 : 0,
    item.set,
    item.usedAt,
    now,
    released,
  );
  for (const [screen, view] of Object.entries(item.views))
    saveView(db, item.id, { screen, part: '' }, view);
  for (const [part, view] of Object.entries(item.parts))
    saveView(db, item.id, { screen: 'bench', part }, view);
}

function saveView(
  db: DatabasePort,
  id: CanvasItemId,
  { screen, part }: { screen: string; part: string },
  view: View,
): void {
  db.query(
    `INSERT OR REPLACE INTO canvas_views(item_id,class,part,x,y,w,h,z,shelved,folded,zoom,hand)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    screen,
    part,
    view.x ?? null,
    view.y ?? null,
    view.w ?? null,
    view.h ?? null,
    view.z,
    view.shelved ? 1 : 0,
    view.folded ? 1 : 0,
    view.zoom,
    view.hand ? 1 : 0,
  );
}

/** The smallest number that no item holds and that did not become free during the running call. */
export function freeNumber(
  db: DatabasePort,
  folder: string,
  items: readonly Item[],
  callSince: string | undefined,
): number {
  const freed = db
    .query('SELECT number FROM canvas_items WHERE folder=? AND released_at>=?')
    .all(folder, callSince ?? '~') as { number: number | null }[];
  const taken = new Set([...items, ...freed].map(({ number }) => number));
  let number = 1;
  while (taken.has(number)) number++;
  return number;
}
