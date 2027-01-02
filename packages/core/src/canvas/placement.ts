import { columns, overlaps, type Rect, type Size } from './grid';

const inField = ({ x, y, w }: Rect) => x >= 0 && y >= 0 && x + w <= columns;
const free = (rect: Rect, taken: readonly Rect[]) => !taken.some((other) => overlaps(rect, other));

/** The four places next to a window: right, left, below and above. */
export const around = (next: Rect, { w, h }: Size): Rect[] => [
  { x: next.x + next.w, y: next.y, w, h },
  { x: next.x - w, y: next.y, w, h },
  { x: next.x, y: next.y + next.h, w, h },
  { x: next.x, y: next.y - h, w, h },
];

/** Those of them that stand inside a field of the canvas. */
export const sides = (next: Rect, size: Size): Rect[] => around(next, size).filter(inField);

/** The first free place from the top left. A field grows downward, so there is always one. */
export function gap({ w, h }: Size, taken: readonly Rect[]): Rect {
  const floor = Math.max(0, ...taken.map((rect) => rect.y + rect.h));
  for (let y = 0; y < floor; y++)
    for (let x = 0; x + w <= columns; x++) {
      const rect = { x, y, w, h };
      if (free(rect, taken)) return rect;
    }
  return { x: 0, y: floor, w, h };
}

export interface Wanted extends Size {
  /** The place the window had before. */
  at?: Rect | undefined;
  beside?: Rect | undefined;
}

/**
 * A place for a window that covers none of the taken ones: next to the named neighbor, else where
 * it stood before, else the first gap.
 */
export function freePlace({ w, h, at, beside }: Wanted, taken: readonly Rect[]): Rect {
  const size = { w, h };
  const preferred = [
    ...(beside ? sides(beside, size) : []),
    ...(at ? [{ x: at.x, y: at.y, ...size }] : []),
  ];
  return preferred.find((rect) => inField(rect) && free(rect, taken)) ?? gap(size, taken);
}
