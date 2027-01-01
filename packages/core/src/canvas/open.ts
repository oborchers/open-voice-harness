import type { CanvasClass, CanvasItem } from '../contracts';
import { overlaps, type Size } from './grid';
import { viewOf, type Item } from './items';
import { coveredBy, raise, rectOf, shownOn } from './layers';
import { freePlace, type Wanted } from './placement';

/** The size of a window that never had one, in cells. The screen may then fit it to its content. */
export const sizes: Record<CanvasItem['kind'], Size> = {
  decision: { w: 24, h: 18 },
  series: { w: 24, h: 20 },
  document: { w: 36, h: 32 },
  artifact: { w: 36, h: 30 },
  window: { w: 24, h: 30 },
};

export interface Opening {
  items: readonly Item[];
  target: Item;
  kind: CanvasItem['kind'];
  beside?: Item | undefined;
  /** The user may have older windows put into the shelf. A sender only takes a gap. */
  user: boolean;
  /** The window that the user works with. It never moves to make room. */
  active?: string | undefined;
  /** Windows that are opened in the same command. They make no room for each other. */
  together: readonly Item[];
}

const taken = (items: readonly Item[], without: readonly Item[]) =>
  shownOn(items, 'desk')
    .filter((item) => !without.includes(item))
    .flatMap((item) => rectOf(item, 'desk') ?? []);

/** Puts the longest unused windows into the shelf until there is room for the wanted one. */
function makeRoom({ items, target, active, together }: Opening, wanted: Wanted) {
  const candidates = shownOn(items, 'desk')
    .filter((item) => item !== target && !together.includes(item))
    .filter((item) => !item.pinned && item.id !== active)
    .sort((a, b) => a.usedAt.localeCompare(b.usedAt) || (a.number ?? 0) - (b.number ?? 0));
  const removed: Item[] = [target];
  for (const candidate of candidates) {
    removed.push(candidate);
    const found = freePlace(wanted, taken(items, removed));
    if (!found) continue;
    // Only windows in the way of the new place leave.
    for (const item of removed.slice(1))
      if (overlaps(found, rectOf(item, 'desk')!)) viewOf(item, 'desk').shelved = true;
    return found;
  }
}

/** Gives the target a place on the desk that covers nothing. False if there is none. */
function placeOnDesk(opening: Opening, mayMakeRoom: boolean): boolean {
  const { items, target, beside, kind } = opening;
  const size = rectOf(target, 'desk');
  const wanted: Wanted = {
    ...(size ?? sizes[kind]),
    at: size,
    beside: beside && rectOf(beside, 'desk'),
  };
  const found =
    freePlace(wanted, taken(items, [target])) ??
    (mayMakeRoom ? makeRoom(opening, wanted) : undefined);
  if (!found) return false;
  Object.assign(viewOf(target, 'desk'), found, { shelved: false });
  raise(items, target);
  return true;
}

/** Opening on a phone leaves the desk as it is. A new item waits in the shelf there. */
function openOnPhone({ target }: Opening): void {
  if (target.state === 'inbox') viewOf(target, 'desk').shelved = true;
  viewOf(target, 'phone').shelved = false;
  target.state = 'canvas';
}

/**
 * Lays an item into a gap, also back out of the shelf. Without room it stays where it was, so
 * nothing covers another window unasked.
 */
export function openItem(opening: Opening, screen: CanvasClass): void {
  if (screen === 'phone') return openOnPhone(opening);
  const { items, target, user } = opening;
  const view = target.views.desk;
  const shown = target.state === 'canvas' && view?.shelved === false && view.x !== undefined;
  if (shown && !opening.beside) {
    // "Show me the five" has to bring a covered window into sight.
    if (user && coveredBy(items, target, 'desk')) raise(items, target);
    return;
  }
  if (placeOnDesk(opening, user)) target.state = 'canvas';
}
