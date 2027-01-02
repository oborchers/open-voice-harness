import type { CanvasCommand } from '../contracts';
import { InputError } from '../contracts';
import { placed } from './arrange';
import { columns, inside, rows, type Rect } from './grid';
import type { Item } from './items';
import { raise } from './layers';
import { label } from './targets';

const half = { w: columns / 2, h: rows / 2 };
const third = columns / 3;
const full = (x: number, w: number): Rect => ({ x, y: 0, w, h: rows });

export const zones: Record<Exclude<NonNullable<CanvasCommand['zone']>, 'center'>, Rect> = {
  left: full(0, half.w),
  right: full(half.w, half.w),
  top: { x: 0, y: 0, w: columns, h: half.h },
  bottom: { x: 0, y: half.h, w: columns, h: half.h },
  top_left: { x: 0, y: 0, ...half },
  top_right: { x: half.w, y: 0, ...half },
  bottom_left: { x: 0, y: half.h, ...half },
  bottom_right: { x: half.w, y: half.h, ...half },
  left_third: full(0, third),
  center_third: full(third, third),
  right_third: full(2 * third, third),
  left_two_thirds: full(0, 2 * third),
  center_two_thirds: full(third / 2, 2 * third),
  right_two_thirds: full(third, 2 * third),
  all: full(0, columns),
};

/** The middle of a screen page at the size that the window has. */
const centered = ({ w, h }: Rect): Rect =>
  inside({ x: (columns - w) / 2, y: (rows - h) / 2, w, h });

/** What the log says about the window that is tiled. */
export interface Tiled {
  /** Place and size from before the tiles, and whether they are from another topic. */
  before: { place: Partial<Rect>; foreign: boolean } | undefined;
  /** The row that the window stood in before it was tiled, while it still is. */
  row: number | undefined;
}

/**
 * Fills a part of one screen page of its topic with a window, counted from the row that it stands
 * in, and brings it to the front. Or gives it back the place and size from before it was tiled.
 * No other window moves. Returns false for a place from another topic, which stays as it is.
 */
export function tile(
  items: readonly Item[],
  target: Item,
  command: CanvasCommand,
  { before, row }: Tiled,
): boolean {
  const rect = placed(target, command);
  const { zone, restore } = command;
  if ((zone === undefined) === (restore === undefined))
    throw new InputError('tile needs one of zone and restore');
  const view = target.views.desk!;
  if (zone === undefined) {
    if (!before) throw new InputError(`${label(target)} has no size from before tiling`);
    if (before.foreign) return false;
    Object.assign(view, inside({ ...rect, ...before.place }));
  } else {
    const area = zone === 'center' ? centered(rect) : zones[zone];
    Object.assign(view, area, { y: (row ?? rect.y) + area.y, folded: false });
  }
  raise(items, target);
  return true;
}
