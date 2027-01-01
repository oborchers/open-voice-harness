import type { CanvasClass, CanvasCommand, CanvasItemRef, CanvasResult } from '../contracts';
import { InputError, parseId } from '../contracts';
import { label, move, requireShown, resize } from './arrange';
import { freeNumber, loadItems, saveItem, type Item } from './items';
import { lower, raise, shownOn } from './layers';
import { appendCommand, changesByOthers, changesOf, latestSeq, selectedItem } from './log';
import type { Author, Entry } from './log';
import { openItem } from './open';
import type { CanvasCaller, CanvasPorts, CanvasSender } from './ports';
import { counts, present } from './present';

const pageSize = 100;
const actions = ['list', 'open', 'close', 'move', 'resize', 'raise', 'lower', 'shelve'] as const;
type Action = (typeof actions)[number];
const onPhone: readonly Action[] = ['list', 'open', 'close'];

const shownOnScreen = (item: Item, screen: CanvasClass) =>
  item.state === 'canvas' && !item.views[screen]?.shelved;

/** One command while it runs on the loaded items. */
interface Run {
  folder: string;
  command: CanvasCommand;
  screen: CanvasClass;
  author: Author;
  now: string;
  items: Item[];
  before: Map<string, Item>;
}

/** Things on the canvas of a working folder, their arrangement and the log of its commands. */
export class Canvas {
  constructor(private readonly ports: CanvasPorts) {}

  /** A request_id makes a repeated command answer as the first time, without a second effect. */
  run(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const action = this.supported(command);
    const work = () =>
      action === 'list' ? this.list(folder, caller, command) : this.apply(folder, caller, command);
    const { request_id: key, ...rest } = command;
    if (key === undefined || action === 'list') return this.ports.transaction(work);
    const scope = JSON.stringify(['canvas', folder, caller.principal]);
    const fingerprint = JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
    return this.ports.mutate(scope, key, fingerprint, work);
  }

  /** What a sender brings without being asked waits in the inbox, with a number. */
  receive(folder: string, sender: CanvasSender, ref: string): number | undefined {
    return this.ports.transaction(() => {
      const items = loadItems(this.ports.db, folder);
      const known = items.find((item) => item.ref === ref);
      if (known) return known.number ?? undefined;
      const item = this.create(folder, items, ref);
      const now = this.ports.clock.now();
      saveItem(this.ports.db, folder, item, now);
      const { principal, name = principal } = sender;
      // Logged so that a list with since shows it. It is no arrangement for undo.
      this.record(folder, [item.id], {
        time: now,
        author: { principal, name, user: false },
        action: 'receive',
        input: { ref },
        changes: changesOf(undefined, item),
      });
      return item.number ?? undefined;
    });
  }

  private record(folder: string, refs: string[], entry: Entry): void {
    appendCommand(this.ports.db, folder, entry);
    if (entry.changes.length)
      this.ports.announce(folder, 'canvas.changed', refs, {
        seq: latestSeq(this.ports.db, folder),
      });
  }

  private supported({ action, class: screen }: CanvasCommand): Action {
    const known = actions.find((name) => name === action);
    if (!known) throw new InputError(`${action} is not available yet`);
    if (screen === 'phone' && !onPhone.includes(known))
      throw new InputError(`${action} is not available on the phone, which has no windows`);
    return known;
  }

  private load(folder: string, caller: CanvasCaller, command: CanvasCommand): Run {
    const items = loadItems(this.ports.db, folder);
    const name = command.sender ?? caller.principal;
    return {
      folder,
      command,
      screen: command.class ?? 'desk',
      author: { principal: caller.principal, name, user: caller.user },
      now: this.ports.clock.now(),
      items,
      before: new Map(items.map((item) => [item.id, structuredClone(item)])),
    };
  }

  private create(folder: string, items: Item[], ref: string): Item {
    const subject = this.ports.subject(folder, ref);
    if (!subject) throw new InputError(`There is nothing to open under ${ref}`);
    const since = this.ports.callSince(folder);
    const item: Item = {
      id: parseId('itm', this.ports.ids.next('itm')),
      ref,
      number: subject.kind === 'window' ? null : freeNumber(this.ports.db, folder, items, since),
      state: 'inbox',
      pinned: false,
      set: null,
      usedAt: this.ports.clock.now(),
      views: {},
    };
    items.push(item);
    return item;
  }

  private find({ items }: Run, named: CanvasItemRef): Item {
    const found = items.find(
      (item) =>
        item.number === named || item.id === named || (item.number === null && item.ref === named),
    );
    if (!found || found.state === 'gone') throw new InputError(`There is no item ${named}`);
    return found;
  }

  private optional(run: Run, named: CanvasItemRef | undefined): Item | undefined {
    return named === undefined ? undefined : this.find(run, named);
  }

  private one(run: Run): Item {
    const { item, action } = run.command;
    if (item === undefined) throw new InputError(`${action} needs item`);
    return this.find(run, item);
  }

  /** The items of close and shelve: item, items or a named set. */
  private several(run: Run): Item[] {
    const { item, items, set, action } = run.command;
    const named = items ?? (item === undefined ? [] : [item]);
    const found = named.map((name) => this.find(run, name));
    if (set !== undefined) {
      const members = run.items.filter((entry) => entry.set === set);
      if (!members.length) throw new InputError(`There is no set ${set}`);
      found.push(...members);
    }
    if (!found.length) throw new InputError(`${action} needs item, items or set`);
    return [...new Set(found)];
  }

  private open(run: Run): Item {
    const { ref, item, beside } = run.command;
    if (ref === undefined && item === undefined) throw new InputError('open needs item or ref');
    const target =
      ref === undefined
        ? this.one(run)
        : (run.items.find((entry) => entry.ref === ref) ?? this.create(run.folder, run.items, ref));
    const kind = this.ports.subject(run.folder, target.ref)?.kind ?? 'artifact';
    openItem(
      {
        items: run.items,
        target,
        kind,
        beside: this.optional(run, beside),
        user: run.author.user,
        active: selectedItem(this.ports.db, run.folder),
      },
      run.screen,
    );
    return target;
  }

  private shelve(run: Run): void {
    const named = this.several(run);
    const visible = shownOn(run.items, 'desk');
    if (run.command.others) {
      for (const item of visible) if (!named.includes(item)) item.views.desk!.shelved = true;
      return;
    }
    for (const item of named) {
      if (item.state !== 'canvas')
        throw new InputError(`${label(item)} is in the inbox, not on the canvas`);
      if (visible.includes(item)) item.views.desk!.shelved = true;
    }
  }

  /** Runs the action and returns the one item that it was aimed at, if it has one. */
  private perform(run: Run): Item | undefined {
    const { command, items } = run;
    if (command.action === 'open') return this.open(run);
    if (command.action === 'close') {
      for (const item of this.several(run)) item.state = 'gone';
      return;
    }
    if (command.action === 'shelve') return void this.shelve(run);
    const target = this.one(run);
    if (command.action === 'move') move(items, target, command, this.optional(run, command.beside));
    else if (command.action === 'resize') resize(target, command);
    else this.layer(run, target);
    return target;
  }

  private layer(run: Run, target: Item): void {
    const { command, items } = run;
    requireShown(target, command);
    const { action, over, under } = command;
    const other = requireShown(this.optional(run, action === 'raise' ? over : under), command);
    if (other === target) throw new InputError(`${action} needs two different items`);
    (action === 'raise' ? raise : lower)(items, target, other);
  }

  private apply(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const run = this.load(folder, caller, command);
    const target = this.perform(run);
    if (target) target.usedAt = run.now;
    const changes = run.items.flatMap((item) => changesOf(run.before.get(item.id), item));
    const changed = new Set(changes.map(({ item }) => item));
    for (const item of run.items)
      if (changed.has(item.id) || item === target || !run.before.has(item.id))
        saveItem(this.ports.db, folder, item, run.now);
    // A click that changes nothing is still logged: it says what the user works with. An item
    // that got no place is not what the user works with.
    const used = target && shownOnScreen(target, run.screen) ? target.id : undefined;
    if (changes.length || (caller.user && used))
      this.record(folder, [...changed], {
        time: run.now,
        author: run.author,
        action: command.action,
        input: { ...command, ...(used && { target: used }) },
        changes,
      });
    const context = this.presentation(run);
    return {
      seq: latestSeq(this.ports.db, folder),
      items: run.items
        .filter((item) => changed.has(item.id) || item === target)
        .map((item) => present(context, item)),
      counts: counts({ ...context, items: run.items.filter((item) => item.state !== 'gone') }),
    };
  }

  private presentation({ folder, items, screen }: Run) {
    return {
      items,
      screen,
      selected: selectedItem(this.ports.db, folder),
      subject: (ref: string) => this.ports.subject(folder, ref),
    };
  }

  /** Fixed windows first, then by number. With since only what others changed, and those items. */
  private list(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const run = this.load(folder, caller, command);
    const context = this.presentation(run);
    const ordered = [...run.items].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    const result = { seq: latestSeq(this.ports.db, folder), counts: counts(context) };
    if (command.since === undefined) {
      // The number of the last item goes on, also when earlier ones left in between.
      const rest = command.after
        ? ordered.filter(({ number }) => (number ?? 0) > Number(command.after))
        : ordered;
      const page = rest.slice(0, pageSize);
      return {
        ...result,
        items: page.map((item) => present(context, item)),
        ...(rest.length > pageSize && { next: String(page.at(-1)!.number) }),
      };
    }
    const after = Math.max(command.since, Number(command.after ?? 0));
    const found = changesByOthers(this.ports.db, folder, after, run.author, pageSize + 1);
    const changes = found.slice(0, pageSize);
    const touched = new Set(changes.flatMap(({ items }) => items));
    return {
      ...result,
      items: ordered.filter(({ id }) => touched.has(id)).map((item) => present(context, item)),
      changes,
      ...(found.length > pageSize && { next: String(changes.at(-1)!.seq) }),
    };
  }
}
