import type { CanvasClass, CanvasCommand, CanvasResult } from '../contracts';
import { InputError, topicsInUse } from '../contracts';
import { Fields } from './fields';
import { forgetItem, loggedTopic } from './history';
import { itemNumber, loadItems, releaseItems, renameItem, saveItem, type Item } from './items';
import { appendCommand, changesByOthers, changesOf, latestSeq, selectedItem } from './log';
import type { Entry } from './log';
import { createItem, perform } from './perform';
import type { CanvasCaller, CanvasPorts, CanvasSender } from './ports';
import { counts, present, topicList } from './present';
import { adopt, canvasFolders, relocate } from './relocate';
import type { Run } from './targets';
import { isStep, takeBack, type Step } from './undo';
import { isView, presentView } from './views';

const pageSize = 100;
const onPhone: readonly CanvasCommand['action'][] = [
  'list',
  'open',
  'close',
  'pin',
  'unpin',
  'zoom',
  'focus',
  'enlarge',
  'restore',
  'undo',
  'redo',
];

const shownOnScreen = (item: Item, screen: CanvasClass) =>
  item.state === 'canvas' && !item.views[screen]?.shelved;

/** Things on the canvas of a working folder, their arrangement and the log of its commands. */
export class Canvas {
  constructor(private readonly ports: CanvasPorts) {}

  /** A request_id makes a repeated command answer as the first time, without a second effect. */
  run(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const { action, class: screen } = command;
    if (screen === 'phone' && !onPhone.includes(action))
      throw new InputError(`${action} is not available on the phone, which has no windows`);
    const work = () => this.answer(folder, caller, command);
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
      const item = createItem(this.ports, folder, items, ref);
      const now = this.ports.clock.now();
      const fields = this.fields(folder);
      if (fields.homeless(item)) fields.settle(items, item);
      saveItem(this.ports.db, folder, item, now);
      const { principal, name = principal } = sender;
      // Logged so that a list with since shows it. It is no arrangement for undo.
      this.record(folder, [item.id], {
        time: now,
        author: { principal, name, user: false },
        action: 'receive',
        input: { ref },
        changes: changesOf(undefined, item).map((change) => ({
          ...change,
          topic: fields.topic(item),
        })),
      });
      return item.number ?? undefined;
    });
  }

  /**
   * Keeps an item in the field of its topic after what it shows changed: in another topic, or
   * waiting again after it was settled, with `back`.
   */
  follow(folder: string, sender: CanvasSender, ref: string, back = false): void {
    this.ports.transaction(() => {
      const items = loadItems(this.ports.db, folder);
      const item = items.find((one) => one.ref === ref);
      if (!item) return;
      const moved = relocate(this.ports, folder, { items, item }, back);
      if (!moved) return;
      const time = this.ports.clock.now();
      saveItem(this.ports.db, folder, item, time);
      const { principal, name = principal } = sender;
      const author = { principal, name, user: false };
      this.record(folder, [item.id], { time, author, ...moved });
    });
  }

  /** Once at the start: brings what an earlier version stored into the fields of the topics. */
  adopt(): void {
    for (const folder of canvasFolders(this.ports.db))
      this.ports.transaction(() => {
        const time = this.ports.clock.now();
        const changes = adopt(this.ports, folder, time);
        if (!changes.length) return;
        const author = { principal: 'ovh', name: 'OVH', user: false };
        const entry = { time, author, action: 'receive', input: {}, changes };
        this.record(folder, [...new Set(changes.map(({ item }) => item))], entry);
      });
  }

  /**
   * What replaces something takes over its number and place. A closed one is forgotten, so that no
   * undo brings the old one back.
   */
  replace(folder: string, sender: CanvasSender, from: string, to: string): void {
    this.ports.transaction(() => {
      const item = loadItems(this.ports.db, folder).find((one) => one.ref === from);
      if (item) {
        renameItem(this.ports.db, folder, from, to);
        const { principal, name = principal } = sender;
        // The topic of before, so that a follow sees when the new one stands in another.
        const topic = loggedTopic(this.ports.db, folder, item.id);
        // Logged as an arrival: a list with since names the item, and no undo takes it back.
        this.record(folder, [item.id], {
          time: this.ports.clock.now(),
          author: { principal, name, user: false },
          action: 'receive',
          input: { ref: to },
          changes: [
            { item: item.id, property: 'on_canvas', from: item.state, to: item.state, topic },
          ],
        });
      }
      this.release(folder, from);
    });
  }

  number(folder: string, ref: string): number | undefined {
    return itemNumber(this.ports.db, folder, ref);
  }

  /**
   * Takes what a reference names off the canvas for good, because it was deleted or is done. That
   * is no command of anyone: the log forgets the item, so that no undo brings it back.
   */
  release(folder: string, ref: string): void {
    this.ports.transaction(() => {
      for (const { id, live } of releaseItems(this.ports.db, folder, ref, this.ports.clock.now())) {
        forgetItem(this.ports.db, folder, id);
        if (live)
          this.ports.announce(folder, 'canvas.changed', [id], {
            seq: latestSeq(this.ports.db, folder),
          });
      }
    });
  }

  private record(folder: string, refs: string[], entry: Entry): void {
    appendCommand(this.ports.db, folder, entry);
    if (entry.changes.length)
      this.ports.announce(folder, 'canvas.changed', refs, {
        seq: latestSeq(this.ports.db, folder),
      });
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
      fields: this.fields(folder),
      conflicts: [],
    };
  }

  private fields(folder: string): Fields {
    return new Fields((ref) => this.ports.subject(folder, ref));
  }

  private answer(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const { action } = command;
    if (action === 'list') return this.list(folder, caller, command);
    const run = this.load(folder, caller, command);
    if (isView(action)) {
      const target = presentView(this.ports, run, action);
      return this.result(run, target ? [target] : []);
    }
    return this.apply(run, caller);
  }

  private apply(run: Run, caller: CanvasCaller): CanvasResult {
    const { command } = run;
    let target: Item | undefined;
    let step: Step | undefined;
    if (isStep(command.action)) step = takeBack(this.ports, run);
    else target = perform(this.ports, run);
    if (target) target.usedAt = run.now;
    const changes = run.items.flatMap((item) =>
      changesOf(run.before.get(item.id), item).map((change) => ({
        ...change,
        topic: run.fields.topic(item),
      })),
    );
    const changed = new Set(changes.map(({ item }) => item));
    this.save(
      run,
      run.items.filter(
        (item) => changed.has(item.id) || item === target || !run.before.has(item.id),
      ),
    );
    // A click that changes nothing is still logged: it says what the user works with. An item
    // that got no place is not what the user works with.
    const used = target && shownOnScreen(target, run.screen) ? target.id : undefined;
    if (changes.length || step || (caller.user && used)) {
      const input = { ...command, ...(used && { target: used }), undid: step?.undid };
      const entry = { time: run.now, author: run.author, action: command.action, input, changes };
      this.record(run.folder, [...changed], entry);
      step?.mark(latestSeq(this.ports.db, run.folder));
    }
    const result = this.result(
      run,
      run.items.filter((item) => changed.has(item.id) || item === target),
    );
    const conflicts = [...(step?.conflicts ?? []), ...run.conflicts];
    return conflicts.length ? { ...result, conflicts } : result;
  }

  /** Items that left are saved first: they free their reference and number for the others. */
  private save({ folder, now }: Run, items: Item[]): void {
    const gone = (item: Item) => Number(item.state === 'gone');
    for (const item of items.sort((a, b) => gone(b) - gone(a)))
      saveItem(this.ports.db, folder, item, now);
  }

  private result(run: Run, items: readonly Item[]): CanvasResult {
    const context = this.presentation(run);
    return {
      seq: latestSeq(this.ports.db, run.folder),
      items: items.map((item) => present(context, item)),
      counts: counts({ ...context, items: run.items.filter((item) => item.state !== 'gone') }),
    };
  }

  private presentation({ folder, items, screen, fields }: Run) {
    return {
      items,
      screen,
      selected: selectedItem(this.ports.db, folder),
      fields,
      topics: topicsInUse(this.ports.topics(folder)),
    };
  }

  /** Fixed windows first, then by number. With since only what others changed, and those items. */
  private list(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const run = this.load(folder, caller, command);
    const context = this.presentation(run);
    const ordered = [...run.items].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    const result = {
      seq: latestSeq(this.ports.db, folder),
      counts: counts(context),
      topics: topicList(context, ordered),
    };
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
