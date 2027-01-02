import { topicKey } from '../contracts';
import { overlaps, rows, type Rect, type Size } from './grid';
import type { Item } from './items';
import { rectOf } from './layers';
import { gap } from './placement';
import type { CanvasSubject } from './ports';

/** The size of a place that OVH gives by itself: three columns and three rows on a screen page. */
export const autoSize: Size = { w: 32, h: 18 };

/** What gets a place as soon as it arrives. A text of a conversation gets one when it is opened. */
const arriving: ReadonlySet<CanvasSubject['kind']> = new Set(['decision', 'series', 'document']);

/**
 * Each topic is a field of its own, as wide as the screen. It grows downward and places count from
 * its top left corner. Items without a topic share one. A settled item holds no place.
 */
export class Fields {
  private readonly subjects = new Map<string, CanvasSubject | undefined>();
  constructor(private readonly read: (ref: string) => CanvasSubject | undefined) {}

  subject(ref: string): CanvasSubject | undefined {
    if (!this.subjects.has(ref)) this.subjects.set(ref, this.read(ref));
    return this.subjects.get(ref);
  }

  /** The key of the topic of an item, empty without one. */
  topic({ ref }: Item): string {
    return topicKey(this.subject(ref)?.topic ?? '');
  }

  settled({ ref }: Item): boolean {
    return this.subject(ref)?.settled === true;
  }

  /** Whether the item holds a place on the desk, shown or still waiting for its first opening. */
  holds(item: Item): boolean {
    const view = item.views.desk;
    return item.state !== 'gone' && view?.x !== undefined && !view.shelved && !this.settled(item);
  }

  /** The places that others hold in the topic of an item. */
  taken(items: readonly Item[], of: Item, without: readonly Item[] = [of]): Rect[] {
    const topic = this.topic(of);
    return items
      .filter((item) => !without.includes(item) && this.holds(item) && this.topic(item) === topic)
      .flatMap((item) => rectOf(item, 'desk') ?? []);
  }

  /** Whether another item holds part of the place of this one. */
  crowded(items: readonly Item[], item: Item): boolean {
    const rect = rectOf(item, 'desk')!;
    return this.taken(items, item).some((other) => overlaps(other, rect));
  }

  /** Whether the item should have a place and has none yet. */
  homeless(item: Item): boolean {
    const kind = this.subject(item.ref)?.kind;
    return !!kind && arriving.has(kind) && !this.settled(item) && !rectOf(item, 'desk');
  }

  /** Gives an item the first gap of its topic, at its size. */
  settle(items: readonly Item[], item: Item): void {
    const size = rectOf(item, 'desk') ?? autoSize;
    const view = (item.views.desk ??= { z: 0, shelved: false, folded: false, zoom: 100 });
    Object.assign(view, gap(size, this.taken(items, item)));
  }
}

/** The rows of a topic: a screen page, or more once something stands below it. */
export const bottomOf = (taken: readonly Rect[]): number =>
  Math.max(0, ...taken.map(({ y, h }) => y + h));

export const heightOf = (taken: readonly Rect[]): number => Math.max(rows, bottomOf(taken));
