import type { CanvasCommand, CanvasPresent } from '../contracts';
import { InputError, parseId } from '../contracts';
import { move, requireShown, resize, swap } from './arrange';
import { beforeTiling } from './history';
import { freeNumber, type Item } from './items';
import { lower, raise, shownOn } from './layers';
import { selectedItem } from './log';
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
  };
  items.push(item);
  return item;
}

function place(ports: CanvasPorts, run: Run, target: Item, together: readonly Item[]): void {
  openItem(
    {
      items: run.items,
      target,
      kind: kindOf(ports, run.folder)(target.ref),
      beside: optional(run, run.command.beside),
      user: run.author.user,
      active: selectedItem(ports.db, run.folder),
      together,
    },
    run.screen,
  );
}

function open(ports: CanvasPorts, run: Run): Item | undefined {
  const { ref, item, set } = run.command;
  if (set !== undefined) {
    const members = membersOf(run, set);
    for (const member of members) place(ports, run, member, members);
    return;
  }
  if (ref === undefined && item === undefined) throw new InputError('open needs item or ref');
  const target =
    ref === undefined
      ? one(run)
      : (run.items.find((entry) => entry.ref === ref) ??
        createItem(ports, run.folder, run.items, ref));
  place(ports, run, target, []);
  return target;
}

function close(_: CanvasPorts, run: Run): void {
  for (const item of several(run)) item.state = 'gone';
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
  move(run.items, windows, run.command, optional(run, run.command.beside));
  return run.command.set === undefined ? windows[0] : undefined;
}

function resized(_: CanvasPorts, run: Run): Item {
  const target = one(run);
  resize(target, run.command);
  return target;
}

function layer(_: CanvasPorts, run: Run): Item {
  const { command, items } = run;
  const target = one(run);
  requireShown(target, command);
  const { action, over, under } = command;
  const other = requireShown(optional(run, action === 'raise' ? over : under), command);
  if (other === target) throw new InputError(`${action} needs two different items`);
  (action === 'raise' ? raise : lower)(items, target, other);
  return target;
}

function tiled(ports: CanvasPorts, run: Run): Item {
  const target = one(run);
  tile(run.items, target, run.command, ({ id }) => beforeTiling(ports.db, run.folder, id));
  return target;
}

function tidied(ports: CanvasPorts, run: Run): void {
  const defaults = run.command.sizes === 'default' ? kindOf(ports, run.folder) : undefined;
  tidy({ items: run.items, defaults, active: selectedItem(ports.db, run.folder) });
}

type Arranging = Exclude<
  CanvasCommand['action'],
  'list' | 'undo' | 'redo' | CanvasPresent['action']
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
  swap: (_, run) => swap(several(run), run.command),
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
