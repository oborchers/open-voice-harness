/**
 * The workbench of a working folder: which windows lie on it and where new ones go. At most one
 * question lies there, with a window for each of its parts. An answered one shows nowhere.
 */
import { besides, onBench, surface } from './bench-grid';
import { arrange, largestFree, single, wanted, type Role } from './bench-lay';
import type { Fields } from './fields';
import { overlaps, type Rect, type Size } from './grid';
import { newView, type Item, type View } from './items';
import type { QuestionPartTitle } from './ports';

/** A window of the workbench: an item itself with part '', or a part of a question. */
export interface BenchWindow {
  item: Item;
  part: string;
}

export interface BenchItems {
  items: readonly Item[];
  fields: Fields;
  parts: (ref: string) => readonly QuestionPartTitle[];
}

// An approval is read in full, so it lies beside the question like what is referred to.
const ownTexts: ReadonlySet<string> = new Set(['reply', 'facts', 'context']);

export const viewAt = ({ item, part }: BenchWindow): View | undefined =>
  part ? item.parts[part] : item.views.bench;

const ensure = ({ item, part }: BenchWindow): View =>
  part ? (item.parts[part] ??= newView()) : (item.views.bench ??= newView());

const same = (a: BenchWindow, b: BenchWindow) => a.item === b.item && a.part === b.part;

/** The place of a window that has one. */
export function rectAt(window: BenchWindow): Rect | undefined {
  const view = viewAt(window);
  if (view?.x === undefined) return;
  return { x: view.x, y: view.y!, w: view.w!, h: view.h! };
}

const lies = (window: BenchWindow) => {
  const view = viewAt(window);
  return view?.x !== undefined && !view.shelved;
};

export function put(window: BenchWindow, rect: Rect, hand = false): void {
  const view = ensure(window);
  Object.assign(view, onBench(rect), { shelved: false });
  if (hand) view.hand = true;
  else delete view.hand;
}

export class Workbench {
  constructor(private readonly of: BenchItems) {}

  isQuestion(item: Item): boolean {
    const kind = this.of.fields.subject(item.ref)?.kind;
    return kind === 'decision' || kind === 'series';
  }

  private waits(item: Item): boolean {
    return item.state !== 'gone' && !this.of.fields.settled(item);
  }

  /** The question that lies on the workbench and waits for the user. */
  question(): Item | undefined {
    return this.of.items.find(
      (item) => this.waits(item) && this.isQuestion(item) && lies({ item, part: '' }),
    );
  }

  /** What shows: the windows of items and of the parts of the question. */
  windows(): BenchWindow[] {
    const question = this.question();
    const things = this.of.items
      .filter((item) => this.waits(item) && lies({ item, part: '' }))
      .filter((item) => item === question || !this.isQuestion(item))
      .map((item) => ({ item, part: '' }));
    const parts = question ? this.partsOf(question).filter(lies) : [];
    return [...things, ...parts.filter((one) => !this.standsAlone(one))];
  }

  private partsOf(item: Item) {
    return this.of.parts(item.ref).map(({ part }) => ({ item, part }));
  }

  /** What a part shows can lie there as an item of its own. Then it shows only once, as that. */
  private standsAlone(window: BenchWindow): boolean {
    return this.standIn(window) !== window;
  }

  /** The window that shows a part: its own, or that of the item which lies there for it. */
  standIn(window: BenchWindow): BenchWindow {
    const item =
      window.part &&
      this.of.items.find(
        (one) => one.ref === window.part && this.waits(one) && lies({ item: one, part: '' }),
      );
    return item ? { item, part: '' } : window;
  }

  /** Takes a window off. A part does not take the place of the item that stood for it. */
  close(window: BenchWindow): void {
    viewAt(window)!.shelved = true;
    const question = this.question();
    if (window.part || !question || question === window.item) return;
    const doubled = this.partsOf(question).find(({ part }) => part === window.item.ref);
    if (doubled) ensure(doubled).shelved = true;
  }

  shows(window: BenchWindow): boolean {
    return this.windows().some((other) => same(other, window));
  }

  role({ item, part }: BenchWindow): Role {
    if (part) return ownTexts.has(part) ? 'text' : 'shown';
    return this.isQuestion(item) ? 'question' : 'added';
  }

  raise(window: BenchWindow): void {
    const view = ensure(window);
    const others = this.windows().filter((other) => !same(other, window));
    const top = Math.max(view.z - 1, ...others.map((other) => viewAt(other)!.z));
    if (view.z <= top) view.z = top + 1;
  }

  private assign(windows: readonly BenchWindow[], area: Rect): void {
    const roles = windows.map((window) => this.role(window));
    arrange(roles, area).forEach((rect, at) => put(windows[at]!, rect));
  }

  /** Next to the neighbor where that is free, else the row of the neighbor makes room. */
  private beside(window: BenchWindow, neighbor: BenchWindow, others: BenchWindow[]): void {
    const next = rectAt(neighbor)!;
    const size = { w: next.w, h: next.h };
    const taken = others.map((other) => rectAt(other)!);
    const free = besides(next, size).find((place) => !taken.some((rect) => overlaps(rect, place)));
    if (free) return put(window, free);
    this.share(window, neighbor, others);
  }

  /** Narrows the windows of one row that nobody placed, so that one more fits after the neighbor. */
  private share(window: BenchWindow, neighbor: BenchWindow, others: BenchWindow[]): void {
    const next = rectAt(neighbor)!;
    const row = others.filter((other) => {
      const rect = rectAt(other)!;
      return rect.y === next.y && rect.h === next.h && !viewAt(other)!.hand;
    });
    // A neighbor that somebody placed keeps its size, and the new window lies in front of it.
    if (!row.some((other) => same(other, neighbor)))
      return put(window, { ...next, x: next.x + next.w / 4, y: next.y + next.h / 8 });
    row.sort((a, b) => rectAt(a)!.x - rectAt(b)!.x);
    const start = rectAt(row[0]!)!.x;
    const end = Math.max(...row.map((other) => rectAt(other)!.x + rectAt(other)!.w));
    const order = row.flatMap((other) => (same(other, neighbor) ? [other, window] : [other]));
    const w = Math.floor((end - start) / order.length);
    order.forEach((one, at) => put(one, { ...next, x: start + at * w, w }));
  }

  /** One more window: into a gap, without one into the widest row that nobody arranged. */
  private one(window: BenchWindow, others: BenchWindow[], wants?: Size): void {
    const taken = others.map((other) => rectAt(other)!);
    // The first window of an empty workbench takes the middle, wide enough to read a document.
    if (!taken.length) return put(window, { x: 2200, y: 0, w: 5200, h: surface.h });
    const size = wants ?? wanted[this.role(window)];
    const free = largestFree(taken, single);
    if (free)
      return put(window, { ...free, w: Math.min(free.w, size.w), h: Math.min(free.h, size.h) });
    const movable = others
      .filter((other) => !viewAt(other)!.hand && this.role(other) !== 'question')
      .sort((a, b) => rectAt(b)!.w * rectAt(b)!.h - rectAt(a)!.w * rectAt(a)!.h);
    if (movable[0]) return this.share(window, movable[0], others);
    const step = (others.length % 5) * 300;
    put(window, { x: surface.w / 3 + step, y: surface.h / 6 + step, ...size });
  }

  /**
   * A question with its parts: over the largest free area. Without one, whatever nobody placed is
   * laid out anew with it. What somebody placed stays where it is.
   */
  private group(windows: BenchWindow[], others: BenchWindow[]): void {
    const need = windows.length > 1 ? { w: 4000, h: 2800 } : wanted.question;
    const free = largestFree(
      others.map((other) => rectAt(other)!),
      need,
    );
    if (free) return this.assign(windows, free);
    const byHand = others.filter((other) => viewAt(other)!.hand);
    const movable = others.filter((other) => !byHand.includes(other));
    const area = largestFree(
      byHand.map((other) => rectAt(other)!),
      need,
    );
    this.assign([...windows, ...movable], area ?? surface);
  }

  /** Gives windows that are to show a place. No other window moves, unless there is no room. */
  place(windows: BenchWindow[], neighbor?: BenchWindow, size?: Size): void {
    const others = this.windows().filter((other) => !windows.some((one) => same(one, other)));
    const [first, ...more] = windows;
    if (!first) return;
    if (neighbor && !more.length) return this.beside(first, neighbor, others);
    if (!more.length && this.role(first) !== 'question') return this.one(first, others, size);
    this.group(windows, others);
  }

  /** Places what the question has gained since it was laid there. What was put away stays away. */
  placeNew(): void {
    const question = this.question();
    if (!question) return;
    for (const one of this.partsOf(question))
      if (!rectAt(one) && !viewAt(one)?.shelved && !this.standsAlone(one)) this.place([one]);
  }

  /** Lays a question there. It replaces the one before, and comes back as it lay. */
  openQuestion(item: Item): void {
    const window = { item, part: '' };
    if (this.shows(window)) return;
    for (const other of this.of.items)
      if (other !== item && other.views.bench && this.isQuestion(other))
        other.views.bench.shelved = true;
    if (rectAt(window)) {
      item.views.bench!.shelved = false;
      return this.placeNew();
    }
    const parts = this.partsOf(item).filter(
      (one) => !viewAt(one)?.shelved && !this.standsAlone(one),
    );
    this.place([window, ...parts]);
  }

  /** Lays anything else there: where it was before while that is free, else into a gap. */
  openThing(item: Item, neighbor?: BenchWindow, size?: Size): void {
    const window = { item, part: '' };
    if (this.shows(window) && !neighbor) return;
    const before = rectAt(window);
    const taken = this.windows().filter((other) => !same(other, window));
    // What somebody placed comes back there, also in front of what lies there now.
    const free = () => !taken.some((other) => overlaps(rectAt(other)!, before!));
    if (before && !neighbor && (item.views.bench!.hand || free())) {
      item.views.bench!.shelved = false;
      return;
    }
    this.place([window], neighbor, size);
  }

  /** Lays everything out anew, also what somebody placed. */
  tidy(): void {
    const order: Role[] = ['question', 'text', 'shown', 'added'];
    const windows = this.windows().sort(
      (a, b) =>
        order.indexOf(this.role(a)) - order.indexOf(this.role(b)) ||
        Number(a.item.number) - Number(b.item.number),
    );
    this.assign(windows, surface);
  }
}
