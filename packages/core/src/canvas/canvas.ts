import type {
  CanvasClass,
  CanvasCommand,
  CanvasConflict,
  CanvasItem,
  CanvasResult,
  Filed,
} from '../contracts';
import { InputError, topicsInUse } from '../contracts';
import { assignmentOf } from './assign';
import { benchOf, performOnBench } from './bench-commands';
import { presentBench } from './bench-present';
import { handOn } from './send';
import { Fields } from './fields';
import { filedPorts, Filings } from './filing';
import { forgetItem, loggedTopic } from './history';
import { itemNumber, loadItems, releaseItems, renameItem, saveItem, type Item } from './items';
import { appendCommand, changesByOthers, changesOf, latestSeq, selectedItem } from './log';
import type { Entry } from './log';
import { createItem, perform } from './perform';
import type { CanvasCaller, CanvasPorts, CanvasSender } from './ports';
import { counts, present, topicList } from './present';
import { adopt, canvasFolders, filedAll, filedAs, relocate } from './relocate';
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
  'send',
  'withdraw',
  'assign',
];

/** What a command changed, each change with the topic that its item is in now. */
const changesIn = ({ items, before, fields }: Run) =>
  items.flatMap((item) =>
    changesOf(before.get(item.id), item).map((change) => ({
      ...change,
      topic: fields.topic(item),
    })),
  );

/** A result with what the command left as it is, and why. */
const noted = (result: CanvasResult, conflicts: CanvasConflict[], hint?: string): CanvasResult => ({
  ...result,
  ...(conflicts.length && { conflicts }),
  ...(hint && { hint }),
});

const shownOnScreen = (item: Item, screen: CanvasClass) =>
  screen === 'bench'
    ? item.views.bench?.shelved === false
    : item.state === 'canvas' && !item.views[screen]?.shelved;

/** Things on the canvas of a working folder, their arrangement and the log of its commands. */
export class Canvas {
  private readonly filings: Filings;
  private readonly ports: CanvasPorts;

  /** The domain sees every subject and topic as it is filed by hand. */
  constructor(ports: CanvasPorts) {
    this.filings = new Filings(ports.db);
    this.ports = filedPorts(ports, this.filings);
  }

  /** Where a thing stands, given what its sender says and under what it is filed. */
  filed(folder: string, key: string, sent: Filed): Filed {
    return this.filings.of(folder).resolve(key, sent);
  }

  /** The topics that single things were filed under. */
  filedTopics(folder: string) {
    return this.filings.of(folder).targets();
  }

  /** A request_id makes a repeated command answer as the first time, without a second effect. */
  run(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const { action, class: screen } = command;
    if (screen === 'phone' && !onPhone.includes(action))
      throw new InputError(`${action} is not available on the phone, which has no windows`);
    const work = () => this.answer(folder, caller, command);
    const { request_id: key, ...rest } = command;
    // A command that fails is rolled back, and so is what it may have read into the filing.
    const kept = <T>(run: () => T): T => {
      try {
        return run();
      } catch (error) {
        this.filings.forget(folder);
        throw error;
      }
    };
    if (key === undefined || action === 'list') return kept(() => this.ports.transaction(work));
    const scope = JSON.stringify(['canvas', folder, caller.principal]);
    const fingerprint = JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
    return kept(() => this.ports.mutate(scope, key, fingerprint, work));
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
      const time = this.ports.clock.now();
      const { principal, name = principal } = sender;
      const author = { principal, name, user: false };
      if (moved) {
        saveItem(this.ports.db, folder, item, time);
        this.record(folder, [item.id], { time, author, ...moved });
      }
      this.layNewParts(folder, { time, author });
    });
  }

  /** What the question on the workbench has gained takes its place there. */
  private layNewParts(folder: string, { time, author }: Pick<Entry, 'time' | 'author'>): void {
    const run = this.load(folder, author, { action: 'open', class: 'bench' });
    benchOf(this.ports, run).placeNew();
    const changes = run.items.flatMap((item) => changesOf(run.before.get(item.id), item));
    if (!changes.length) return;
    const changed = new Set(changes.map(({ item }) => item));
    this.save(
      run,
      run.items.filter((item) => changed.has(item.id)),
    );
    const entry = { time, author, action: 'receive', input: { class: 'bench' }, changes };
    this.record(folder, [...changed], entry);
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
    if (action === 'assign') return this.assign(run);
    if (action === 'send' || action === 'withdraw') {
      const { order, items } = handOn(this.ports, run);
      return { ...this.result(run, items), order };
    }
    if (isView(action)) {
      if (run.screen === 'bench')
        throw new InputError(`${action} is not available on the workbench`);
      const target = presentView(this.ports, run, action);
      return this.result(run, target ? [target] : []);
    }
    return this.apply(run, caller);
  }

  /** Files a thing under another topic, or a topic elsewhere. The log keeps it. */
  private assign(run: Run): CanvasResult {
    const before = filedAll(run);
    const { rule, target } = assignmentOf(this.ports, run);
    const { folder, author, now: time } = run;
    const named = target ? [target] : [];
    if (!this.filings.of(folder).add(rule, author.user))
      return { ...this.result(run, named), hint: 'The user filed this, so it stays there.' };
    const input = { ...run.command, rule, ...(target && { target: target.id }) };
    appendCommand(this.ports.db, folder, { time, author, action: 'assign', input, changes: [] });
    return this.result(run, [...new Set([...this.refile(run, before), ...named])]);
  }

  /**
   * After the filing changed: every item that it touches takes its place in its topic, and the
   * screens read questions, sheets and places again. Returns those items.
   */
  private refile(run: Run, before: ReadonlyMap<string, string>): Item[] {
    const { folder, author, now: time, items } = run;
    this.filings.forget(folder);
    run.fields = this.fields(folder);
    const changed = items.filter(
      (item) => item.state !== 'gone' && filedAs(run.fields, item) !== before.get(item.id),
    );
    for (const item of changed) {
      const moved = relocate(this.ports, folder, { items, item }, false);
      if (!moved) continue;
      saveItem(this.ports.db, folder, item, time);
      this.record(folder, [item.id], { time, author, ...moved });
    }
    if (changed.length) this.announceFiled(folder, changed);
    return changed;
  }

  private announceFiled(folder: string, changed: readonly Item[]): void {
    const seq = latestSeq(this.ports.db, folder);
    const ids = changed.map(({ id }) => id);
    this.ports.announce(folder, 'canvas.changed', ids, { seq });
    const refs = (prefix: string) =>
      changed.flatMap(({ ref }) => (ref.startsWith(prefix) ? [ref] : []));
    this.ports.announce(folder, 'decision.changed', refs('dec_'), {});
    this.ports.announce(folder, 'document.changed', refs('doc_'), {});
  }

  /** A step through the history, or a command on the surface that it names. */
  private act(run: Run): { target?: Item | undefined; step?: Step | undefined } {
    if (isStep(run.command.action)) return { step: takeBack(this.ports, run) };
    const act = run.screen === 'bench' ? performOnBench : perform;
    return { target: act(this.ports, run) };
  }

  private apply(run: Run, caller: CanvasCaller): CanvasResult {
    // A step through the history may take a correction back.
    const filed = isStep(run.command.action) ? filedAll(run) : undefined;
    const { target, step } = this.act(run);
    // Nothing was taken back, because only a correction of the user was left.
    if (step?.refused) return noted(this.result(run, []), [], step.hint);
    if (target) target.usedAt = run.now;
    const changed = this.store(run, caller, { target, step });
    const refiled = new Set(filed && this.refile(run, filed));
    const result = this.result(
      run,
      run.items.filter((item) => changed.has(item.id) || refiled.has(item) || item === target),
    );
    return noted(result, [...(step?.conflicts ?? []), ...run.conflicts], step?.hint);
  }

  /** Saves what a command changed and logs it. Returns the items that it changed. */
  private store(
    run: Run,
    caller: CanvasCaller,
    { target, step }: { target?: Item | undefined; step?: Step | undefined },
  ): Set<string> {
    const { command } = run;
    const changes = changesIn(run);
    const changed = new Set<string>(changes.map(({ item }) => item));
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
    return changed;
  }

  /** Items that left are saved first: they free their reference and number for the others. */
  private save({ folder, now }: Run, items: Item[]): void {
    const gone = (item: Item) => Number(item.state === 'gone');
    for (const item of items.sort((a, b) => gone(b) - gone(a)))
      saveItem(this.ports.db, folder, item, now);
  }

  private result(run: Run, items: readonly Item[]): CanvasResult {
    const context = this.presentation(run);
    const seq = latestSeq(this.ports.db, run.folder);
    if (run.screen === 'bench') return { seq, items: this.benchItems(run, items) };
    return {
      seq,
      items: items.map((item) => present(context, item)),
      counts: counts({ ...context, items: run.items.filter((item) => item.state !== 'gone') }),
    };
  }

  private benchItems(run: Run, items: readonly Item[]): CanvasItem[] {
    const bench = benchOf(this.ports, run);
    const parts = (ref: string) => this.ports.parts(run.folder, ref);
    const own = { db: this.ports.db, folder: run.folder, bench, parts };
    return presentBench({ ...this.presentation(run), ...own }, items);
  }

  private presentation({ folder, items, screen, fields }: Run) {
    return {
      items,
      screen,
      selected: selectedItem(this.ports.db, folder),
      fields,
      topics: topicsInUse(this.ports.topics(folder)),
      sent: (ref: string) => this.ports.orders.latest(folder, ref),
    };
  }

  /** Fixed windows first, then by number. With since only what others changed, and those items. */
  private list(folder: string, caller: CanvasCaller, command: CanvasCommand): CanvasResult {
    const run = this.load(folder, caller, command);
    const context = this.presentation(run);
    const bench = run.screen === 'bench';
    // The workbench lists what lies on it, and with since also what left it.
    const windows = bench ? benchOf(this.ports, run).windows() : [];
    const lying = new Set(windows.map(({ item }) => item));
    const ordered = [...run.items]
      .filter((item) => !bench || command.since !== undefined || lying.has(item))
      .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    const shown = (items: readonly Item[]) =>
      bench ? this.benchItems(run, items) : items.map((item) => present(context, item));
    const result = {
      seq: latestSeq(this.ports.db, folder),
      counts: counts(context),
      topics: topicList(context, ordered),
    };
    if (command.since === undefined) {
      const recipients = this.ports.orders.recipients(folder);
      // The number of the last item goes on, also when earlier ones left in between.
      const rest = command.after
        ? ordered.filter(({ number }) => (number ?? 0) > Number(command.after))
        : ordered;
      const page = rest.slice(0, pageSize);
      return {
        ...result,
        ...(recipients.length && { recipients }),
        items: shown(page),
        ...(rest.length > pageSize && { next: String(page.at(-1)!.number) }),
      };
    }
    const after = Math.max(command.since, Number(command.after ?? 0));
    const found = changesByOthers(this.ports.db, folder, after, run.author, {
      limit: pageSize + 1,
      bench,
    });
    const changes = found.slice(0, pageSize);
    const touched = new Set(changes.flatMap(({ items }) => items));
    return {
      ...result,
      items: shown(ordered.filter(({ id }) => touched.has(id))),
      changes,
      ...(found.length > pageSize && { next: String(changes.at(-1)!.seq) }),
    };
  }
}
