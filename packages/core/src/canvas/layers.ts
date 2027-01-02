import type { CanvasClass } from '../contracts';
import type { Fields } from './fields';
import { headRows, overlaps, type Rect } from './grid';
import type { Item } from './items';

/** The items that show on a screen, not in the inbox or the shelf. */
export function shownOn(items: readonly Item[], screen: CanvasClass): Item[] {
  return items.filter((item) => item.state === 'canvas' && item.views[screen]?.shelved === false);
}

/** The place and size of an item on a screen, if it has one. */
export function rectOf(item: Item, screen: CanvasClass): Rect | undefined {
  const view = item.views[screen];
  if (view?.x === undefined) return;
  return { x: view.x, y: view.y!, w: view.w!, h: view.h! };
}

/** The window of the same topic that covers part of a shown one, the frontmost one. */
export function coveredBy(
  items: readonly Item[],
  item: Item,
  screen: CanvasClass,
  fields: Fields,
): Item | undefined {
  // Every window that shows has a place.
  const rect = rectOf(item, screen)!;
  const z = item.views[screen]!.z;
  const topic = fields.topic(item);
  const above = shownOn(items, screen).filter((other) => {
    if (other.id === item.id || other.views[screen]!.z <= z) return false;
    if (fields.settled(other) || fields.topic(other) !== topic) return false;
    return overlaps(rect, rectOf(other, screen)!);
  });
  return above.sort((a, b) => b.views[screen]!.z - a.views[screen]!.z)[0];
}

const layers = (items: readonly Item[], except: Item) =>
  shownOn(items, 'desk')
    .filter((item) => item.id !== except.id)
    .map((item) => item.views.desk!);

/**
 * Brings a window to the front, or only in front of another one. Where both share a field, the head
 * of the one behind stays free.
 */
export function raise(items: readonly Item[], target: Item, over?: Item, sameField = true): void {
  const view = target.views.desk!;
  if (!over) {
    const top = Math.max(...layers(items, target).map(({ z }) => z), view.z - 1);
    if (view.z <= top) view.z = top + 1;
    return;
  }
  const z = over.views.desk!.z + 1;
  const others = layers(items, target);
  if (others.some((other) => other.z === z))
    for (const other of others) if (other.z >= z) other.z++;
  view.z = z;
  if (sameField) keepHeadFree(target, over);
}

/** Moves a window down so that the head of the one behind it stays visible. */
function keepHeadFree(target: Item, back: Item): void {
  const rect = rectOf(target, 'desk')!;
  const behind = rectOf(back, 'desk')!;
  if (!overlaps(rect, { ...behind, h: headRows })) return;
  target.views.desk!.y = behind.y + headRows;
}

/** Lays a window behind all others, or only behind another one. */
export function lower(items: readonly Item[], target: Item, under?: Item): void {
  const view = target.views.desk!;
  if (!under) {
    const bottom = Math.min(...layers(items, target).map(({ z }) => z), view.z + 1);
    if (view.z >= bottom) view.z = bottom - 1;
    return;
  }
  const z = under.views.desk!.z - 1;
  const others = layers(items, target);
  if (others.some((other) => other.z === z))
    for (const other of others) if (other.z <= z) other.z--;
  view.z = z;
}
