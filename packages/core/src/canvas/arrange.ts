import type { CanvasCommand } from '../contracts';
import { InputError } from '../contracts';
import { bottomOf, type Fields } from './fields';
import { clamp, columns, inside, maxFitHeight, minHeight, minWidth, overlaps, rows } from './grid';
import type { Rect } from './grid';
import type { Item } from './items';
import { rectOf } from './layers';
import { gap, sides } from './placement';
import { label } from './targets';

const notThere = (item: Item, command: CanvasCommand) =>
  new InputError(`${label(item)} is not on the canvas. Open it first to ${command.action} it`);

/** The place that an item holds, on the canvas or still waiting for its first opening. */
export function placed(item: Item, command: CanvasCommand): Rect {
  const rect = rectOf(item, 'desk');
  if (item.state === 'gone' || !rect || item.views.desk!.shelved) throw notThere(item, command);
  return rect;
}

export function shown(item: Item, command: CanvasCommand): Rect {
  if (item.state !== 'canvas') throw notThere(item, command);
  return placed(item, command);
}

/** The smallest rect that holds all of them. */
function around(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  const w = Math.max(...rects.map((rect) => rect.x + rect.w)) - x;
  const h = Math.max(...rects.map((rect) => rect.y + rect.h)) - y;
  return { x, y, w, h };
}

/** Shifts windows together, only as far as all of them stay inside their fields. */
function shift(windows: readonly Item[], from: Rect, to: Rect): void {
  const all = around(windows.map((item) => rectOf(item, 'desk')!));
  const dx = clamp(to.x - from.x, -all.x, columns - all.x - all.w);
  const dy = Math.max(to.y - from.y, -all.y);
  for (const { views } of windows) {
    views.desk!.x! += dx;
    views.desk!.y! += dy;
  }
}

export interface Moving {
  items: readonly Item[];
  moved: readonly Item[];
  command: CanvasCommand;
  fields: Fields;
}

/** Next to the neighbor where there is room, else over whatever lies there. */
function nextTo({ items, moved, fields }: Moving, next: Rect, rect: Rect): Rect {
  const others = fields.taken(items, moved[0]!, moved);
  const places = sides(next, rect);
  const free = places.find((place) => !others.some((other) => overlaps(place, other)));
  return free ?? places[0] ?? inside({ ...rect, x: next.x + next.w, y: next.y });
}

/** Without a neighbor in their topic the windows of each topic take a gap there. */
function moveBeside(moving: Moving, neighbor: Item): void {
  const { items, moved, command, fields } = moving;
  if (moved.includes(neighbor)) throw new InputError('move needs a neighbor that stays');
  const next = placed(neighbor, command);
  const near = moved.filter((item) => fields.topic(item) === fields.topic(neighbor));
  if (near.length) {
    const from = around(near.map((item) => rectOf(item, 'desk')!));
    shift(moved, from, nextTo({ ...moving, moved: near }, next, from));
    return;
  }
  for (const topic of new Set(moved.map((item) => fields.topic(item)))) {
    const group = moved.filter((item) => fields.topic(item) === topic);
    const from = around(group.map((item) => rectOf(item, 'desk')!));
    shift(group, from, gap(from, fields.taken(items, group[0]!, moved)));
  }
}

function destination({ items, moved, command, fields }: Moving, from: Rect): Rect {
  const { x, y, edge } = command;
  if (x === undefined && y === undefined && !edge)
    throw new InputError('move needs x or y, an edge or beside');
  const floor = bottomOf(moved.flatMap((item) => fields.taken(items, item, moved)));
  const edges = {
    left: { x: 0 },
    right: { x: columns },
    top: { y: 0 },
    bottom: { y: Math.max(rows, floor) - from.h },
  };
  const wanted = { ...from, ...(edge ? edges[edge] : { x: x ?? from.x, y: y ?? from.y }) };
  // A window may go right below the lowest one, and one that stands lower stays.
  return inside(wanted, Math.max(rows, floor + from.h, from.y + from.h));
}

/**
 * Moves one window, or the windows of a set together by the same offset, each in the field of its
 * own topic.
 */
export function move(moving: Moving, neighbor: Item | undefined): void {
  const { moved, command } = moving;
  const from = around(moved.map((item) => placed(item, command)));
  if (neighbor) moveBeside(moving, neighbor);
  else shift(moved, from, destination(moving, from));
}

/** The new width and height in the one form that the command uses. */
function asked(command: CanvasCommand, { w, h }: Rect): [number, number] {
  const { scale, fit } = command;
  const explicit = command.w !== undefined || command.h !== undefined;
  if (Number(explicit) + Number(scale !== undefined) + Number(fit !== undefined) !== 1)
    throw new InputError('resize needs one of w and h, scale or fit');
  if (scale !== undefined) return [w * scale, h * scale];
  if (fit !== undefined) return [w, Math.min(fit, maxFitHeight)];
  return [command.w ?? w, command.h ?? h];
}

export function resize(target: Item, command: CanvasCommand): void {
  const rect = placed(target, command);
  const [w, h] = asked(command, rect);
  const size = { w: clamp(w, minWidth, columns), h: clamp(h, minHeight, rows) };
  Object.assign(target.views.desk!, inside({ ...rect, ...size }));
}

export function swap(windows: readonly Item[], command: CanvasCommand, fields: Fields): void {
  const [first, second] = windows;
  if (windows.length !== 2 || !first || !second)
    throw new InputError('swap needs two different items');
  const [a, b] = [shown(first, command), shown(second, command)];
  if (fields.topic(first) !== fields.topic(second)) {
    const named = (item: Item) => fields.subject(item.ref)?.topic || 'no topic';
    throw new InputError(
      `swap needs two items of one topic, because each topic has its own places: ${label(first)} is in ${named(first)}, ${label(second)} in ${named(second)}`,
    );
  }
  Object.assign(first.views.desk!, b);
  Object.assign(second.views.desk!, a);
}

/** The window that raise and lower may name must show as well. */
export function requireShown(item: Item | undefined, command: CanvasCommand): Item | undefined {
  if (item) shown(item, command);
  return item;
}
