import type { CanvasItem } from '../contracts';
import type { Fields } from './fields';
import { rectOf, type Item } from './items';
import { sizes } from './open';
import { gap } from './placement';

export interface Tidying {
  items: readonly Item[];
  fields: Fields;
  /** Absent keeps the size that each window has. */
  defaults?: ((ref: string) => CanvasItem['kind']) | undefined;
  /** Only the topic of this item is tidied. Absent for all of them. */
  of?: Item | undefined;
}

/** Lays the windows of one field side by side in the order of their numbers. Pinned ones stay. */
function tidyField({ defaults }: Tidying, field: readonly Item[]): void {
  // Everything that holds a place has one.
  const taken = field.filter((item) => item.pinned).map((item) => rectOf(item, 'desk')!);
  for (const item of field.filter((item) => !item.pinned)) {
    const { w, h } = defaults ? sizes[defaults(item.ref)] : rectOf(item, 'desk')!;
    const place = gap({ w, h }, taken);
    Object.assign(item.views.desk!, place);
    taken.push(place);
  }
}

/** Tidies every topic on its own: windows and what still waits for its first opening. */
export function tidy(tidying: Tidying): void {
  const { items, fields, of } = tidying;
  const holding = items
    .filter((item) => fields.holds(item))
    // A fixed window has no number and comes first.
    .sort((a, b) => Number(a.number) - Number(b.number));
  for (const topic of new Set((of ? [of] : holding).map((item) => fields.topic(item))))
    tidyField(
      tidying,
      holding.filter((item) => fields.topic(item) === topic),
    );
}
