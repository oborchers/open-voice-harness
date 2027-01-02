/** The commands of the canvas as they act on the workbench: the same names, the same log. */
import type { CanvasCommand, CanvasItemRef } from '../contracts';
import { InputError } from '../contracts';
import { put, rectAt, viewAt, Workbench, type BenchWindow } from './bench';
import { wanted } from './bench-lay';
import { fine, least, onBench, surface } from './bench-grid';
import type { Rect } from './grid';
import { beforeTiling } from './history';
import type { Item } from './items';
import { createItem } from './perform';
import type { CanvasPorts } from './ports';
import { sides } from './placement';
import { wantedZoom } from './properties';
import { find, label, membersOf, one, type Run } from './targets';
import { zones } from './tile';

interface Acting {
  ports: CanvasPorts;
  run: Run;
  bench: Workbench;
}

export const benchOf = (ports: CanvasPorts, run: Run): Workbench =>
  new Workbench({
    items: run.items,
    fields: run.fields,
    parts: (ref) => ports.parts(run.folder, ref),
  });

const partsOf = ({ ports, run }: Acting, item: Item) => ports.parts(run.folder, item.ref);

/**
 * The window that an item and a part name. What is a part of the question on the workbench is
 * that part, also when it is named by its own number.
 */
function windowOf(acting: Acting, item: Item, part: string | undefined): BenchWindow {
  if (part !== undefined) {
    if (!partsOf(acting, item).some((one) => one.part === part))
      throw new InputError(`${label(item)} has no part ${part}. list with class bench names them`);
    return { item, part };
  }
  const question = acting.bench.question();
  const own = { item, part: '' };
  if (!question || question === item || acting.bench.shows(own)) return own;
  const within = partsOf(acting, question).some((one) => one.part === item.ref);
  return within ? { item: question, part: item.ref } : own;
}

/** A window that lies on the workbench. */
function lying(acting: Acting, window: BenchWindow): BenchWindow {
  if (acting.bench.shows(window)) return window;
  throw new InputError(
    `${label(window.item)} is not on the workbench. Open it first with class bench`,
  );
}

const target = (acting: Acting): BenchWindow =>
  lying(acting, windowOf(acting, one(acting.run), acting.run.command.part));

const neighbor = (acting: Acting, named: CanvasItemRef | undefined): BenchWindow | undefined => {
  if (named === undefined) return;
  return lying(acting, windowOf(acting, find(acting.run, named), undefined));
};

function itemToOpen({ ports, run }: Acting): Item {
  const { ref, item } = run.command;
  if (ref === undefined && item === undefined) throw new InputError('open needs item or ref');
  if (ref === undefined) return one(run);
  const known = run.items.find((entry) => entry.ref === ref);
  if (known) return known;
  const made = createItem(ports, run.folder, run.items, ref);
  // What arrives here first gets its place in the field of its topic as every arrival does.
  if (run.fields.homeless(made)) run.fields.settle(run.items, made);
  return made;
}

/** Brings a part back, after its question if that does not lie there. */
function openPart(acting: Acting, window: BenchWindow): void {
  acting.bench.openQuestion(window.item);
  const view = viewAt(window);
  if (view?.x === undefined) acting.bench.place([window]);
  else view.shelved = false;
}

/**
 * Puts a window where the command says, which counts as placed by hand. One that does not lie
 * there yet comes in its usual size and moves no other.
 */
function putAt({ bench }: Acting, window: BenchWindow, { x, y }: CanvasCommand): void {
  const rect = rectAt(window) ?? { x: 0, y: 0, ...wanted[bench.role(window)] };
  put(window, { ...rect, x: x ?? rect.x, y: y ?? rect.y }, true);
}

function open(acting: Acting): Item {
  const { bench, run } = acting;
  const item = itemToOpen(acting);
  if (run.fields.settled(item))
    throw new InputError(`${label(item)} is answered and does not wait for the user`);
  const { part, beside } = run.command;
  const next = neighbor(acting, beside);
  const window = windowOf(acting, item, part);
  const { x, y } = run.command;
  const pointed = x !== undefined || y !== undefined;
  if (window.part) openPart(acting, window);
  else if (bench.isQuestion(item)) bench.openQuestion(item);
  else if (!pointed) bench.openThing(item, next);
  if (pointed) putAt(acting, window, run.command);
  bench.raise(window);
  return item;
}

/** The windows that a command on many names. */
function named(acting: Acting): BenchWindow[] {
  const { item, items, set, part } = acting.run.command;
  if (part !== undefined) return [target(acting)];
  const found = (items ?? (item === undefined ? [] : [item])).map((name) => find(acting.run, name));
  if (set !== undefined) found.push(...membersOf(acting.run, set));
  if (!found.length) throw new InputError('close needs item, items or set');
  return [...new Set(found)].map((entry) => lying(acting, windowOf(acting, entry, undefined)));
}

/** Takes windows off the workbench. The items stay where they are everywhere else. */
function close(acting: Acting): Item | undefined {
  const windows = named(acting);
  for (const window of windows) acting.bench.close(window);
  return windows.length === 1 ? windows[0]!.item : undefined;
}

const edgesOf = ({ w, h }: Rect) => ({
  left: { x: 0 },
  right: { x: surface.w - w },
  top: { y: 0 },
  bottom: { y: surface.h - h },
});

/** Next to a neighbor: the first side with room on the surface, else the first side at all. */
function besideOf(rect: Rect, next: Rect): Rect {
  const places = sides(next, rect).concat({ ...rect, x: next.x + next.w, y: next.y });
  const inside = places.find((place) => {
    const kept = onBench(place);
    return kept.x === place.x && kept.y === place.y;
  });
  return inside ?? places[0]!;
}

function move(acting: Acting): Item {
  const window = target(acting);
  const { x, y, edge, beside } = acting.run.command;
  if (x === undefined && y === undefined && !edge && beside === undefined)
    throw new InputError('move needs x or y, an edge or beside');
  const rect = rectAt(window)!;
  const next = neighbor(acting, beside);
  const wanted = next
    ? besideOf(rect, rectAt(next)!)
    : { ...rect, ...(edge ? edgesOf(rect)[edge] : { x: x ?? rect.x, y: y ?? rect.y }) };
  put(window, wanted, true);
  acting.bench.raise(window);
  return window.item;
}

function askedSize(command: CanvasCommand, { w, h }: Rect): [number, number] {
  const { scale, fit } = command;
  const explicit = command.w !== undefined || command.h !== undefined;
  if (Number(explicit) + Number(scale !== undefined) + Number(fit !== undefined) !== 1)
    throw new InputError('resize needs one of w and h, scale or fit');
  if (scale !== undefined) return [w * scale, h * scale];
  if (fit !== undefined) return [w, fit];
  return [command.w ?? w, command.h ?? h];
}

function resize(acting: Acting): Item {
  const window = target(acting);
  const rect = rectAt(window)!;
  const [w, h] = askedSize(acting.run.command, rect);
  const width = Math.max(w, least.w);
  const height = Math.max(h, least.h);
  put(window, { ...rect, w: width, h: height }, true);
  return window.item;
}

/** A part of the surface, as a zone of a screen page names it on the canvas. */
function zoneRect(zone: NonNullable<CanvasCommand['zone']>, rect: Rect): Rect {
  if (zone === 'center')
    return { ...rect, x: (surface.w - rect.w) / 2, y: (surface.h - rect.h) / 2 };
  const { x, y, w, h } = zones[zone];
  return { x: x * fine, y: y * fine, w: w * fine, h: h * fine };
}

function tile(acting: Acting): Item {
  const { ports, run } = acting;
  const window = target(acting);
  const { item, part } = window;
  const { zone, restore } = run.command;
  if ((zone === undefined) === (restore === undefined))
    throw new InputError('tile needs one of zone and restore');
  const rect = rectAt(window)!;
  if (zone !== undefined) put(window, zoneRect(zone, rect), true);
  else {
    const before = beforeTiling(ports.db, run.folder, { id: item.id, part });
    if (!before) throw new InputError(`${label(item)} has no size from before tiling`);
    put(window, { ...rect, ...before.place }, true);
  }
  acting.bench.raise(window);
  return item;
}

function layer(acting: Acting): Item {
  const window = target(acting);
  const { action, over, under } = acting.run.command;
  const other = neighbor(acting, action === 'raise' ? over : under);
  if (action === 'raise' && !other) acting.bench.raise(window);
  else {
    const others = acting.bench.windows().map((entry) => viewAt(entry)!.z);
    const view = viewAt(window)!;
    if (other) view.z = viewAt(other)!.z + (action === 'raise' ? 1 : -1);
    else view.z = Math.min(...others) - 1;
  }
  return window.item;
}

function zoom(acting: Acting): Item {
  const window = target(acting);
  const view = viewAt(window)!;
  view.zoom = wantedZoom(acting.run.command, view.zoom);
  return window.item;
}

const actions: Partial<Record<CanvasCommand['action'], (acting: Acting) => Item | undefined>> = {
  open,
  close,
  move,
  resize,
  tile,
  raise: layer,
  lower: layer,
  zoom,
  tidy: ({ bench }) => void bench.tidy(),
};

/** Runs an action on the workbench and returns the one item that it was aimed at, if any. */
export function performOnBench(ports: CanvasPorts, run: Run): Item | undefined {
  const { action } = run.command;
  const perform = actions[action];
  if (!perform) throw new InputError(`${action} is not available on the workbench`);
  return perform({ ports, run, bench: benchOf(ports, run) });
}
