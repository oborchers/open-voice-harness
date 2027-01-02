import type { CanvasConflict, DatabasePort } from '../contracts';
import { InputError } from '../contracts';
import { keepOnBench } from './bench-grid';
import { inside } from './grid';
import {
  lastStanding,
  loggedTopic,
  markUndone,
  redoable,
  standing,
  topicMover,
  type Logged,
} from './history';
import { freeNumber, loadGone, type Item, rectOf } from './items';
import { same, setValue, valueOf, type Author, type Change } from './log';
import type { CanvasPorts } from './ports';
import type { Run } from './targets';

/** What undo or redo did: the properties it left, and how to note it in the log. */
export interface Step {
  conflicts: CanvasConflict[];
  /** The commands that this one takes back, which redo needs again. */
  undid?: number[] | undefined;
  /** What stays of the user's, and why. */
  hint?: string | undefined;
  /** Nothing at all was taken back. */
  refused?: boolean | undefined;
  mark(seq: number): void;
}

const identity = ({ principal, name }: Author) => JSON.stringify([principal, name]);

const touches = (change: Change) => (other: Change) =>
  other.item === change.item &&
  other.property === change.property &&
  other.class === change.class &&
  other.part === change.part;

/** Who changed the property after the command, if that keeps it as it is. */
function blocker(item: Item, change: Change, author: Author, later: readonly Logged[]) {
  const changed = later.filter((entry) => entry.changes.some(touches(change)));
  const other = changed.find((entry) => identity(entry.author) !== identity(author));
  if (other) return other.author.name;
  if (same(valueOf(item, change), change.to)) return;
  return changed.at(-1)?.author.name ?? 'someone else';
}

/**
 * Brings a gone item back while its subject exists and no other item shows it, under another
 * number if its own is taken. Otherwise returns who stands in the way.
 */
function comeBack({ ports, run, later }: Reverting, item: Item): string | undefined {
  const live = run.items.filter((other) => other !== item && other.state !== 'gone');
  const twin = live.find((other) => other.ref === item.ref);
  if (twin || !ports.subject(run.folder, item.ref)) {
    const brought = later.find(({ changes }) => changes.some((change) => change.item === twin?.id));
    return brought?.author.name ?? 'someone else';
  }
  if (item.number !== null && live.some((other) => other.number === item.number))
    item.number = freeNumber(ports.db, run.folder, live, ports.callSince(run.folder));
}

/** A window on the desk needs a place. Without one it cannot lose it or leave the shelf. */
function homeless(item: Item, { property, class: screen, from }: Change): boolean {
  if (item.state !== 'canvas' || screen !== 'desk') return false;
  if (property === 'place' || property === 'size') return from === null;
  return property === 'shelved' && from === false && item.views.desk?.x === undefined;
}

interface Reverting {
  ports: CanvasPorts;
  run: Run;
  author: Author;
  later: readonly Logged[];
}

/** Whether a place or size to put back is one from another topic than the item is in now. */
function elsewhere({ run }: Reverting, item: Item, change: Change): boolean {
  const { property, from, topic, class: screen } = change;
  if ((property !== 'place' && property !== 'size') || from === null || screen === 'bench')
    return false;
  return topic !== undefined && topic !== run.fields.topic(item);
}

/** Puts back one property of one command. Returns who stands in the way, if anyone does. */
function revert(context: Reverting, item: Item, change: Change): string | undefined {
  const { author, later } = context;
  if (item.state === 'gone' && change.property !== 'on_canvas') return;
  if (same(valueOf(item, change), change.from) || homeless(item, change)) return;
  if (elsewhere(context, item, change))
    return topicMover(context.ports.db, context.run.folder, item.id);
  const by = blocker(item, change, author, later);
  if (by !== undefined) return by;
  const inTheWay =
    item.state === 'gone' && change.from !== null ? comeBack(context, item) : undefined;
  if (inTheWay !== undefined) return inTheWay;
  setValue(item, change, change.from);
}

function revertEntry(context: Reverting, entry: Logged): CanvasConflict[] {
  return entry.changes.flatMap((change) => {
    const item = context.run.items.find(({ id }) => id === change.item);
    const by = item && revert(context, item, change);
    if (!item || by === undefined) return [];
    const { id, number } = item;
    const { property, part } = change;
    return [{ item: id, ...(number !== null && { number }), ...(part && { part }), property, by }];
  });
}

/**
 * A place or size that came back beside a size or place that stayed can reach beyond the side of
 * the field. The window then moves only as far as needed, as it does on resize.
 */
function keepInside(items: readonly Item[]): void {
  for (const item of items) {
    const rect = rectOf(item, 'desk');
    if (rect) Object.assign(item.views.desk!, inside(rect));
    for (const view of [item.views.bench, ...Object.values(item.parts)])
      if (view?.x !== undefined && view.w !== undefined) keepOnBench(view);
  }
}

/**
 * An item that lies on the workbench stays, also when the step of the canvas that brought it is
 * taken back.
 */
function keepOnWorkbench(run: Run): void {
  for (const item of run.items)
    if (item.state === 'gone' && item.views.bench?.shelved === false) item.state = 'inbox';
}

/**
 * An item that came back onto the canvas or out of the shelf may still stand where it was in
 * another topic. It takes a gap in its topic now, and the step says so.
 */
function followTopics(ports: CanvasPorts, run: Run): CanvasConflict[] {
  return run.items.flatMap((item) => {
    const { id, number } = item;
    if (run.fields.holds(run.before.get(id)!) || !run.fields.holds(item)) return [];
    const was = loggedTopic(ports.db, run.folder, id, 'place');
    if (was === undefined || was === run.fields.topic(item)) return [];
    run.fields.settle(run.items, item);
    const by = topicMover(ports.db, run.folder, id);
    const conflict = { item: id, ...(number !== null && { number }), property: 'place' as const };
    return [{ ...conflict, by }];
  });
}

/** Adds the items of these commands that left the canvas since. */
function withGone(db: DatabasePort, run: Run, entries: readonly Logged[]): void {
  const known = new Set<string>(run.items.map(({ id }) => id));
  const missing = entries.flatMap(({ changes }) =>
    changes.map(({ item }) => item).filter((id) => !known.has(id)),
  );
  for (const item of loadGone(db, run.folder, missing)) {
    run.items.push(item);
    run.before.set(item.id, structuredClone(item));
  }
}

/** The commands that undo names and those that stay and came after the first of them. */
function chosen(db: DatabasePort, run: Run) {
  const { by, since } = run.command;
  const history = historyOf(run);
  const after = since ?? (lastStanding(db, history, by) ?? Number.MAX_SAFE_INTEGER) - 1;
  const entries = standing(db, history, after);
  const others = ({ author }: Logged) =>
    identity(author) !== identity(run.author) && (by === undefined || author.name === by);
  const asked = since === undefined ? entries.slice(0, 1) : entries.filter(others);
  if (!asked.length) throw new InputError('There is nothing to take back');
  // No agent takes back a correction of the user.
  const taken = asked.filter(
    ({ action, author }) => run.author.user || action !== 'assign' || !author.user,
  );
  const hint = taken.length < asked.length ? 'The user filed this, so it stays there.' : undefined;
  return { taken, hint, kept: entries.filter((entry) => !taken.includes(entry)) };
}

const historyOf = ({ folder, command }: Run) => ({ folder, bench: command.class === 'bench' });

/** Takes back the latest command, or all that others gave since a sequence, newest first. */
function undo(ports: CanvasPorts, run: Run): Step {
  const { taken, kept, hint } = chosen(ports.db, run);
  if (!taken.length) return { conflicts: [], hint, refused: true, mark: () => {} };
  withGone(ports.db, run, taken);
  const conflicts = [...taken].reverse().flatMap((entry) => {
    const later = kept.filter(({ seq }) => seq > entry.seq);
    return revertEntry({ ports, run, author: entry.author, later }, entry);
  });
  keepInside(run.items);
  keepOnWorkbench(run);
  conflicts.push(...followTopics(ports, run));
  const undid = taken.map(({ seq }) => seq);
  return { conflicts, undid, hint, mark: (seq) => markUndone(ports.db, undid, seq) };
}

/** Restores what the latest undo took back. */
function redo(ports: CanvasPorts, run: Run): Step {
  const entry = redoable(ports.db, historyOf(run));
  if (!entry) throw new InputError('There is nothing to redo');
  withGone(ports.db, run, [entry]);
  const conflicts = revertEntry({ ports, run, author: entry.author, later: [] }, entry);
  keepInside(run.items);
  keepOnWorkbench(run);
  conflicts.push(...followTopics(ports, run));
  return {
    conflicts,
    mark: (seq) => {
      markUndone(ports.db, entry.input.undid ?? [], null);
      markUndone(ports.db, [entry.seq], seq);
    },
  };
}

export const isStep = (action: string): action is 'undo' | 'redo' =>
  action === 'undo' || action === 'redo';

export const takeBack = (ports: CanvasPorts, run: Run): Step =>
  run.command.action === 'undo' ? undo(ports, run) : redo(ports, run);
