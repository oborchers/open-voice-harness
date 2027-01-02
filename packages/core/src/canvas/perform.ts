import type { CanvasCommand, CanvasPresent } from '../contracts';
import { InputError, parseId } from '../contracts';
import { move, requireShown, resize, swap } from './arrange';
import { beforeTiling, tiledRow, topicMover } from './history';
import { freeNumber, type Item, rectOf } from './items';
import { lower, raise, shownOn } from './layers';
import { openItem } from './open';
import type { CanvasPorts } from './ports';
import { fold, group, pin, ungroup, zoom } from './properties';
import { membersOf, one, optional, several, severalOnCanvas, type Run } from './targets';
import { tidy } from './tidy';
import { tile } from './tile';

const kindOf = (ports: CanvasPorts, folder: string) => (ref: string) =>
  ports.subject(folder, ref)?.kind ?? 'artifact';

export function createItem(ports: CanvasPorts, folder: string, items: Item[], ref: string): Item {
  const subject = ports.subject(folder, ref);
  if (!subject) throw new InputError(`There is nothing to open under ${ref}`);
  const since = ports.callSince(folder);
  const item: Item = {
    id: parseId('itm', ports.ids.next('itm')),
    ref,
    number: subject.kind === 'window' ? null : freeNumber(ports.db, folder, items, since),
    state: 'inbox',
    pinned: false,
    set: null,
    usedAt: ports.clock.now(),
    views: {},
    parts: {},
  };
  items.push(item);
  return item;
}

function place(ports: CanvasPorts, run: Run, target: Item): void {
  openItem(
    {
      items: run.items,
      target,
      kind: kindOf(ports, run.folder)(target.ref),
      beside: optional(run, run.command.beside),
      user: run.author.user,
      fields: run.fields,
    },
    run.screen,
  );
}

/** Moving, resizing or tiling what waits in its place opens it in the same command. */
function lift(run: Run, targets: readonly Item[]): void {
  for (const target of targets) {
    if (target.state !== 'inbox' || !rectOf(target, 'desk') || target.views.desk!.shelved) continue;
    target.state = 'canvas';
    raise(run.items, target);
  }
}

function open(ports: CanvasPorts, run: Run): Item | undefined {
  const { ref, item, set } = run.command;
  if (set !== undefined) {
    for (const member of membersOf(run, set)) place(ports, run, member);
    return;
  }
  if (ref === undefined && item === undefined) throw new InputError('open needs item or ref');
  const target =
    ref === undefined
      ? one(run)
      : (run.items.find((entry) => entry.ref === ref) ??
        createItem(ports, run.folder, run.items, ref));
  place(ports, run, target);
  return target;
}

/**
 * What lies on the workbench stays there, and so does a question that was arranged there: it only
 * leaves the canvas and keeps its number.
 */
function close(ports: CanvasPorts, run: Run): void {
  const kind = kindOf(ports, run.folder);
  for (const item of several(run)) {
    const view = item.views.bench;
    const held = view && (!view.shelved || ['decision', 'series'].includes(kind(item.ref)));
    item.state = held ? 'inbox' : 'gone';
  }
}

function shelve(_: CanvasPorts, run: Run): void {
  const visible = shownOn(run.items, 'desk');
  const { others } = run.command;
  const named = others ? several(run) : severalOnCanvas(run);
  for (const item of visible)
    if (named.includes(item) !== Boolean(others)) item.views.desk!.shelved = true;
}

/** One window, or with set every window of it that shows. */
function moving(run: Run): Item[] {
  const { set, item } = run.command;
  if (set === undefined || item !== undefined) return [one(run)];
  const members = membersOf(run, set);
  const visible = shownOn(run.items, 'desk').filter((entry) => members.includes(entry));
  if (!visible.length) throw new InputError(`No window of set ${set} is on the canvas`);
  return visible;
}

function moved(_: CanvasPorts, run: Run): Item | undefined {
  const windows = moving(run);
  const { items, command, fields } = run;
  move({ items, moved: windows, command, fields }, optional(run, command.beside));
  lift(run, windows);
  return command.set === undefined ? windows[0] : undefined;
}

function resized(_: CanvasPorts, run: Run): Item {
  const target = one(run);
  resize(target, run.command);
  lift(run, [target]);
  return target;
}

function layer(_: CanvasPorts, run: Run): Item {
  const { command, items } = run;
  const target = one(run);
  requireShown(target, command);
  const { action, over, under } = command;
  const other = requireShown(optional(run, action === 'raise' ? over : under), command);
  if (other === target) throw new InputError(`${action} needs two different items`);
  if (action === 'lower') lower(items, target, other);
  else raise(items, target, other, !other || run.fields.topic(other) === run.fields.topic(target));
  return target;
}

function tiled(ports: CanvasPorts, run: Run): Item {
  const target = one(run);
  const { id, number } = target;
  const done = tile(run.items, target, run.command, {
    before: beforeTiling(ports.db, run.folder, { id }),
    row: tiledRow(ports.db, run.folder, id),
  });
  if (done) lift(run, [target]);
  else {
    const by = topicMover(ports.db, run.folder, id);
    run.conflicts.push({ item: id, ...(number !== null && { number }), property: 'place', by });
  }
  return target;
}

/** Items that wait in their places open as they trade them. */
function swapped(_: CanvasPorts, run: Run): void {
  const windows = several(run);
  swap(windows, run.command, run.fields);
  lift(run, windows);
}

function tidied(ports: CanvasPorts, run: Run): void {
  const { items, fields, command } = run;
  const defaults = command.sizes === 'default' ? kindOf(ports, run.folder) : undefined;
  tidy({ items, fields, defaults, of: optional(run, command.item) });
}

type Arranging = Exclude<
  CanvasCommand['action'],
  'list' | 'undo' | 'redo' | 'send' | 'withdraw' | 'assign' | CanvasPresent['action']
>;

const actions: Record<Arranging, (ports: CanvasPorts, run: Run) => Item | undefined | void> = {
  open,
  close,
  shelve,
  move: moved,
  resize: resized,
  raise: layer,
  lower: layer,
  tile: tiled,
  swap: swapped,
  tidy: tidied,
  fold: (_, run) => fold(run),
  unfold: (_, run) => fold(run),
  pin: (_, run) => pin(run),
  unpin: (_, run) => pin(run),
  group: (_, run) => group(run),
  ungroup: (_, run) => ungroup(run),
  zoom: (_, run) => zoom(run),
};

/** Runs an action that arranges and returns the one item that it was aimed at, if it has one. */
export function perform(ports: CanvasPorts, run: Run): Item | undefined {
  return actions[run.command.action as Arranging](ports, run) ?? undefined;
}
