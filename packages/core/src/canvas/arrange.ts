import type { CanvasCommand } from '../contracts';
import { InputError } from '../contracts';
import { columns, inside, maxFitHeight, clamp, minHeight, minWidth, overlaps, rows } from './grid';
import type { Rect } from './grid';
import type { Item } from './items';
import { rectOf, shownOn } from './layers';
import { sides } from './placement';
import { label } from './targets';

export function shown(item: Item, command: CanvasCommand): Rect {
  const rect = rectOf(item, 'desk');
  if (item.state !== 'canvas' || item.views.desk!.shelved || !rect)
    throw new InputError(
      `${label(item)} is not on the canvas. Open it first to ${command.action} it`,
    );
  return rect;
}

/** Next to the neighbor where there is room, else over whatever lies there. */
function nextTo(items: readonly Item[], moved: readonly Item[], next: Rect, rect: Rect): Rect {
  const others = shownOn(items, 'desk')
    .filter((item) => !moved.includes(item))
    .flatMap((item) => rectOf(item, 'desk') ?? []);
  const places = sides(next, rect);
  const free = places.find((place) => !others.some((other) => overlaps(place, other)));
  return free ?? places[0] ?? inside({ ...rect, x: next.x + next.w, y: next.y });
}

const edges = {
  left: { x: 0 },
  right: { x: columns },
  top: { y: 0 },
  bottom: { y: rows },
};

/** The smallest rect that holds all of them. */
function around(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  const w = Math.max(...rects.map((rect) => rect.x + rect.w)) - x;
  const h = Math.max(...rects.map((rect) => rect.y + rect.h)) - y;
  return { x, y, w, h };
}

function destination(
  items: readonly Item[],
  moved: readonly Item[],
  from: Rect,
  { command, neighbor }: { command: CanvasCommand; neighbor: Item | undefined },
): Rect {
  if (neighbor) {
    if (moved.includes(neighbor)) throw new InputError('move needs a neighbor that stays');
    return nextTo(items, moved, shown(neighbor, command), from);
  }
  const { x, y, edge } = command;
  if (x === undefined && y === undefined && !edge)
    throw new InputError('move needs x or y, an edge or beside');
  return inside({ ...from, ...(edge ? edges[edge] : { x: x ?? from.x, y: y ?? from.y }) });
}

/** Moves one window, or the windows of a set together so that they keep their places to each other. */
export function move(
  items: readonly Item[],
  moved: readonly Item[],
  command: CanvasCommand,
  neighbor: Item | undefined,
): void {
  const rects = moved.map((item) => shown(item, command));
  const from = around(rects);
  const to = destination(items, moved, from, { command, neighbor });
  moved.forEach((item, index) => {
    const rect = rects[index]!;
    Object.assign(item.views.desk!, { x: rect.x + to.x - from.x, y: rect.y + to.y - from.y });
  });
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
  const rect = shown(target, command);
  const [w, h] = asked(command, rect);
  const size = { w: clamp(w, minWidth, columns), h: clamp(h, minHeight, rows) };
  Object.assign(target.views.desk!, inside({ ...rect, ...size }));
}

export function swap(windows: readonly Item[], command: CanvasCommand): void {
  const [first, second] = windows;
  if (windows.length !== 2 || !first || !second)
    throw new InputError('swap needs two different items');
  const [a, b] = [shown(first, command), shown(second, command)];
  Object.assign(first.views.desk!, b);
  Object.assign(second.views.desk!, a);
}

/** The window that raise and lower may name must show as well. */
export function requireShown(item: Item | undefined, command: CanvasCommand): Item | undefined {
  if (item) shown(item, command);
  return item;
}
