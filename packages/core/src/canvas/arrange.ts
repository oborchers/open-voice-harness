import type { CanvasCommand } from '../contracts';
import { InputError } from '../contracts';
import { columns, inside, maxFitHeight, clamp, minHeight, minWidth, overlaps, rows } from './grid';
import type { Rect } from './grid';
import type { Item } from './items';
import { rectOf, shownOn } from './layers';
import { sides } from './placement';

function shown(item: Item, command: CanvasCommand): Rect {
  const rect = rectOf(item, 'desk');
  if (item.state !== 'canvas' || item.views.desk!.shelved || !rect)
    throw new InputError(
      `${label(item)} is not on the canvas. Open it first to ${command.action} it`,
    );
  return rect;
}

export const label = ({ number, ref }: Item) => (number === null ? ref : `Item ${number}`);

/** Next to the neighbor where there is room, else over whatever lies there. */
function nextTo(items: readonly Item[], target: Item, neighbor: Item, rect: Rect): Rect {
  const others = shownOn(items, 'desk')
    .filter((item) => item !== target)
    .flatMap((item) => rectOf(item, 'desk') ?? []);
  const next = rectOf(neighbor, 'desk')!;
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

export function move(
  items: readonly Item[],
  target: Item,
  command: CanvasCommand,
  neighbor: Item | undefined,
): void {
  const rect = shown(target, command);
  const { x, y, edge } = command;
  if (neighbor) {
    shown(neighbor, command);
    Object.assign(target.views.desk!, nextTo(items, target, neighbor, rect));
    return;
  }
  if (x === undefined && y === undefined && !edge)
    throw new InputError('move needs x or y, an edge or beside');
  const wanted = { ...rect, ...(edge ? edges[edge] : { x: x ?? rect.x, y: y ?? rect.y }) };
  Object.assign(target.views.desk!, inside(wanted));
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

/** The window that raise and lower may name must show as well. */
export function requireShown(item: Item | undefined, command: CanvasCommand): Item | undefined {
  if (item) shown(item, command);
  return item;
}
