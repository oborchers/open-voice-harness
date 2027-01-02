import type { CanvasClass, CanvasCommand, CanvasConflict, CanvasItemRef } from '../contracts';
import { InputError } from '../contracts';
import type { Fields } from './fields';
import type { Item } from './items';
import type { Author } from './log';

/** One command while it runs on the loaded items. */
export interface Run {
  folder: string;
  command: CanvasCommand;
  screen: CanvasClass;
  author: Author;
  now: string;
  items: Item[];
  before: Map<string, Item>;
  fields: Fields;
  /** What the command left as it is, and why. */
  conflicts: CanvasConflict[];
}

export const label = ({ number, ref }: Item) => (number === null ? ref : `Item ${number}`);

export function find({ items }: Run, named: CanvasItemRef): Item {
  const found = items.find(
    (item) =>
      item.number === named || item.id === named || (item.number === null && item.ref === named),
  );
  if (!found || found.state === 'gone') throw new InputError(`There is no item ${named}`);
  return found;
}

export function optional(run: Run, named: CanvasItemRef | undefined): Item | undefined {
  return named === undefined ? undefined : find(run, named);
}

export function one(run: Run): Item {
  const { item, action } = run.command;
  if (item === undefined) throw new InputError(`${action} needs item`);
  return find(run, item);
}

const named = (run: Run): Item[] => {
  const { item, items } = run.command;
  const names = items ?? (item === undefined ? [] : [item]);
  return names.map((name) => find(run, name));
};

export function membersOf(run: Run, set: string): Item[] {
  const members = run.items.filter((entry) => entry.set === set && entry.state !== 'gone');
  if (!members.length) throw new InputError(`There is no set ${set}`);
  return members;
}

/** The items of an action on many: item, items or a named set. */
export function several(run: Run): Item[] {
  const { set, action } = run.command;
  const found = named(run);
  if (set !== undefined) found.push(...membersOf(run, set));
  if (!found.length) throw new InputError(`${action} needs item, items or set`);
  return [...new Set(found)];
}

export function requireOnCanvas(item: Item): Item {
  if (item.state !== 'canvas')
    throw new InputError(`${label(item)} is in the inbox, not on the canvas`);
  return item;
}

/** Several items that stand on the canvas. A set acts on those of its members that do. */
export function severalOnCanvas(run: Run): Item[] {
  named(run).forEach(requireOnCanvas);
  return several(run).filter((item) => item.state === 'canvas');
}
