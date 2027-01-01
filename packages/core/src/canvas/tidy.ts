import type { CanvasItem, CanvasItemId } from '../contracts';
import { minHeight, minWidth, type Rect, type Size } from './grid';
import type { Item } from './items';
import { rectOf, shownOn } from './layers';
import { sizes } from './open';
import { gap } from './placement';

/** Each step makes all windows that are tidied a bit smaller, until they fit. */
const factors = [1, 0.85, 0.7, 0.55, 0.4];

/** A place for each wanted size, one after the other, or nothing if one of them has no room. */
function arranged(wanted: readonly Size[], factor: number, fixed: readonly Rect[]) {
  const taken = [...fixed];
  for (const { w, h } of wanted) {
    const size = {
      w: Math.max(minWidth, Math.round(w * factor)),
      h: Math.max(minHeight, Math.round(h * factor)),
    };
    const place = gap(size, taken);
    if (!place) return;
    taken.push(place);
  }
  return taken.slice(fixed.length);
}

export interface Tidying {
  items: readonly Item[];
  /** Absent keeps the size that each window has. */
  defaults?: ((ref: string) => CanvasItem['kind']) | undefined;
  /** The window that the user works with. It never goes into the shelf. */
  active?: CanvasItemId | undefined;
}

/**
 * Lays every window without a pin side by side, in the order of their numbers. Pinned ones stay
 * where they are. Where not all fit, the longest unused one goes into the shelf.
 */
export function tidy({ items, defaults, active }: Tidying): void {
  const onDesk = shownOn(items, 'desk');
  // Every window that shows has a place.
  const fixed = onDesk.filter((item) => item.pinned).map((item) => rectOf(item, 'desk')!);
  let windows = onDesk
    .filter((item) => !item.pinned)
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  while (windows.length) {
    const wanted = windows.map((item) =>
      defaults ? sizes[defaults(item.ref)] : rectOf(item, 'desk')!,
    );
    for (const factor of factors) {
      const places = arranged(wanted, factor, fixed);
      if (!places) continue;
      windows.forEach((item, index) => Object.assign(item.views.desk!, places[index]));
      return;
    }
    const [leaving] = windows
      .filter((item) => item.id !== active)
      .sort((a, b) => a.usedAt.localeCompare(b.usedAt));
    if (!leaving) return;
    leaving.views.desk!.shelved = true;
    windows = windows.filter((item) => item !== leaving);
  }
}
