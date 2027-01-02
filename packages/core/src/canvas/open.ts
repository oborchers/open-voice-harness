import type { CanvasClass, CanvasItem } from '../contracts';
import type { Fields } from './fields';
import type { Size } from './grid';
import { viewOf, type Item, rectOf } from './items';
import { coveredBy, raise } from './layers';
import { freePlace } from './placement';

/** The size of a window that never had one, in cells. The screen may then fit it to its content. */
export const sizes: Record<CanvasItem['kind'], Size> = {
  file: { w: 32, h: 18 },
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
  /** A neighbor in another topic says nothing about a place and is passed over. */
  beside?: Item | undefined;
  user: boolean;
  fields: Fields;
}

/** Gives the target a place in the field of its topic that covers nothing. */
function placeOnDesk({ items, target, beside, kind, fields }: Opening): void {
  const at = rectOf(target, 'desk');
  const near = beside && fields.topic(beside) === fields.topic(target) ? beside : undefined;
  const wanted = { ...(at ?? sizes[kind]), at, beside: near && rectOf(near, 'desk') };
  const found = freePlace(wanted, fields.taken(items, target));
  Object.assign(viewOf(target, 'desk'), found, { shelved: false });
  raise(items, target);
}

/** Opening on a phone leaves the desk as it is. An item without a place waits in the shelf there. */
function openOnPhone({ target }: Opening): void {
  if (target.state === 'inbox' && !rectOf(target, 'desk')) viewOf(target, 'desk').shelved = true;
  viewOf(target, 'phone').shelved = false;
  target.state = 'canvas';
}

/** Lays an item into its place or a gap, also back out of the shelf. */
export function openItem(opening: Opening, screen: CanvasClass): void {
  if (screen === 'phone') return openOnPhone(opening);
  const { items, target, user, fields } = opening;
  const view = target.views.desk;
  const shown = target.state === 'canvas' && view?.shelved === false && view.x !== undefined;
  if (shown && !opening.beside) {
    // "Show me the five" has to bring a covered window into sight.
    if (user && coveredBy(items, target, 'desk', fields)) raise(items, target);
    return;
  }
  placeOnDesk(opening);
  target.state = 'canvas';
}
