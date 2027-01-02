/** The place of one part, in the pixels of the card. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * How the user laid out the parts of one question. It is a view of this page alone and lasts until
 * the question is answered.
 */
export interface Layout {
  /** Absent while the parts still stand where the card put them. */
  pinned?: { rects: Record<string, Rect>; height: number };
  /** Parts that were put away, each with the name to bring it back by. */
  away: readonly Away[];
  /** Sheets of the same topic that were laid beside the question. */
  added: readonly string[];
  /** Parts that were taken up, the last one on top. */
  front: readonly string[];
}

export interface Away {
  id: string;
  name: string;
}

export const untouched: Layout = { away: [], added: [], front: [] };

const gap = 16;
/** The size of a part that the card never held. */
const newcomer = { w: 480, h: 360 };
/** The smallest part that can still be read and taken up again. */
export const least = { w: 240, h: 96 };

/**
 * Holds every part where it stands now. Done before the first change by hand, so that the change
 * moves only the part in the hand.
 */
export function pin(layout: Layout, rects: Record<string, Rect>, height: number): Layout {
  return layout.pinned ? layout : { ...layout, pinned: { rects, height } };
}

export function place(layout: Layout, id: string, rect: Rect): Layout {
  const { pinned } = layout;
  if (!pinned) return layout;
  return { ...layout, pinned: { ...pinned, rects: { ...pinned.rects, [id]: rect } } };
}

export const raise = (layout: Layout, id: string): Layout => ({
  ...layout,
  front: [...layout.front.filter((other) => other !== id), id],
});

/** A sheet that was laid beside the question leaves again; a part of the question waits. */
export const putAway = (layout: Layout, { id, name }: Away): Layout =>
  layout.added.includes(id)
    ? { ...layout, added: layout.added.filter((other) => other !== id) }
    : { ...layout, away: [...layout.away.filter((other) => other.id !== id), { id, name }] };

/** It comes back where it was, on top of what may have been laid there since. */
export const bringBack = (layout: Layout, id: string): Layout =>
  raise({ ...layout, away: layout.away.filter((other) => other.id !== id) }, id);

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * A place for a part that has none: the highest free spot under or beside another part, within
 * the width that the card already uses, else under everything.
 */
export function freePlace(rects: Record<string, Rect>, under: Rect | undefined): Rect {
  const all = Object.values(rects);
  const right = Math.max(0, ...all.map(({ x, w }) => x + w));
  const size = { w: Math.min(newcomer.w, under?.w ?? newcomer.w), h: newcomer.h };
  const spots = all
    .flatMap(({ x, y, w, h }) => [
      { x, y: y + h + gap },
      { x: x + w + gap, y },
    ])
    // A spot at the right edge may be narrower, down to what can still be read.
    .map((at) => ({ ...size, ...at, w: Math.min(size.w, right - at.x) }))
    .filter((spot) => spot.w >= least.w && !all.some((rect) => overlaps(rect, spot)))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const bottom = Math.max(0, ...all.map(({ y, h }) => y + h));
  return spots[0] ?? { ...size, x: under?.x ?? 0, y: bottom + gap };
}

/** Lays one more sheet beside the question and pins what stands there, if that was not done. */
export function lay(
  layout: Layout,
  id: string,
  now: { rects: Record<string, Rect>; height: number },
  under: string,
): Layout {
  if (layout.added.includes(id)) return layout;
  const pinned = pin(layout, now.rects, now.height);
  const { rects } = pinned.pinned!;
  // What was put away takes no room.
  const shown = Object.entries(rects).filter(([part]) => !pinned.away.some((a) => a.id === part));
  const spot = rects[id] ?? freePlace(Object.fromEntries(shown), rects[under]);
  const placed = place(pinned, id, spot);
  return raise({ ...placed, added: [...placed.added, id] }, id);
}
