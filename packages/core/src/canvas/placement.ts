import { columns, minHeight, minWidth, overlaps, rows, type Rect, type Size } from './grid';

const inGrid = ({ x, y, w, h }: Rect) => x >= 0 && y >= 0 && x + w <= columns && y + h <= rows;
const free = (rect: Rect, taken: readonly Rect[]) => !taken.some((other) => overlaps(rect, other));

/** The four places next to a window: right, left, below and above. */
export function sides(next: Rect, { w, h }: Size): Rect[] {
  return [
    { x: next.x + next.w, y: next.y, w, h },
    { x: next.x - w, y: next.y, w, h },
    { x: next.x, y: next.y + next.h, w, h },
    { x: next.x, y: next.y - h, w, h },
  ].filter(inGrid);
}

/** The first free place from the top left. */
export function gap({ w, h }: Size, taken: readonly Rect[]): Rect | undefined {
  for (let y = 0; y + h <= rows; y++)
    for (let x = 0; x + w <= columns; x++) {
      const rect = { x, y, w, h };
      if (free(rect, taken)) return rect;
    }
}

const smaller = ({ w, h }: Size): Size => ({
  w: Math.max(minWidth, Math.round((w * 2) / 3)),
  h: Math.max(minHeight, Math.round((h * 2) / 3)),
});

export interface Wanted extends Size {
  /** The place the window had before. */
  at?: Rect | undefined;
  beside?: Rect | undefined;
}

/**
 * A place for a window that covers none of the taken ones: next to the named neighbor, else where
 * it stood before, else the first gap. It gets smaller before it gets no place at all.
 */
export function freePlace(wanted: Wanted, taken: readonly Rect[]): Rect | undefined {
  const { at, beside } = wanted;
  for (const size of [{ w: wanted.w, h: wanted.h }, smaller(wanted)]) {
    const preferred = [...(beside ? sides(beside, size) : []), ...(at ? [{ ...at, ...size }] : [])];
    const found = preferred.find((rect) => inGrid(rect) && free(rect, taken)) ?? gap(size, taken);
    if (found) return found;
  }
}
