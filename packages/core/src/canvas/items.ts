import type { CanvasClass, CanvasItemId, DatabasePort } from '../contracts';

export interface View {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  z: number;
  shelved: boolean;
  folded: boolean;
  zoom: number;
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
}
interface ViewRow {
  item_id: CanvasItemId;
  class: CanvasClass;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  z: number;
  shelved: number;
  folded: number;
  zoom: number;
}

function viewFrom({ x, y, w, h, z, shelved, folded, zoom }: ViewRow): View {
  const place = x === null ? {} : { x, y: y!, w: w!, h: h! };
  return { ...place, z, shelved: !!shelved, folded: !!folded, zoom };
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
  return items.map((row) => ({
    id: row.id,
    ref: row.ref,
    number: row.number,
    state: row.on_canvas ? 'canvas' : 'inbox',
    pinned: !!row.pinned,
    set: row.set_name,
    usedAt: row.used_at,
    views: Object.fromEntries(
      views.filter((view) => view.item_id === row.id).map((view) => [view.class, viewFrom(view)]),
    ),
  }));
}

export function saveItem(db: DatabasePort, folder: string, item: Item, now: string): void {
  const onCanvas = item.state === 'canvas' ? 1 : 0;
  const released = item.state === 'gone' ? now : null;
  db.query(
    `INSERT INTO canvas_items(id,folder,ref,number,on_canvas,pinned,set_name,used_at,opened_at,released_at)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,iif(?5,?9,NULL),?10)
    ON CONFLICT(id) DO UPDATE SET on_canvas=?5, pinned=?6, set_name=?7, used_at=?8,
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
    db.query('INSERT OR REPLACE INTO canvas_views VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      item.id,
      screen,
      view.x ?? null,
      view.y ?? null,
      view.w ?? null,
      view.h ?? null,
      view.z,
      view.shelved ? 1 : 0,
      view.folded ? 1 : 0,
      view.zoom,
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
