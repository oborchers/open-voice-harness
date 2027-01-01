import type { CanvasClass, CanvasItem, CanvasItemId, CanvasResult, CanvasView } from '../contracts';
import { sizeOf, whereOf } from './grid';
import type { Item } from './items';
import { coveredBy, rectOf } from './layers';
import type { CanvasSubject } from './ports';

export interface Presentation {
  items: readonly Item[];
  screen: CanvasClass;
  selected: CanvasItemId | undefined;
  subject(ref: string): CanvasSubject | undefined;
}

/** What a model needs of the place of a window. The phone has no windows and so no place. */
function placed({ items, screen }: Presentation, item: Item) {
  const view = item.views[screen];
  const rect = rectOf(item, screen);
  if (item.state !== 'canvas' || !view || view.shelved || !rect) return {};
  const front = coveredBy(items, item, screen);
  return {
    where: whereOf(rect),
    size: sizeOf(rect),
    ...(front?.number != null && { covered_by: front.number }),
  };
}

const views = (item: Item): CanvasView[] =>
  Object.entries(item.views).map(([screen, view]) => ({ class: screen as CanvasClass, ...view }));

export function present(context: Presentation, item: Item): CanvasItem {
  const subject = context.subject(item.ref);
  const kind = subject?.kind ?? 'artifact';
  return {
    id: item.id,
    ...(item.number === null ? { name: item.ref } : { number: item.number }),
    ref: item.ref,
    kind,
    // A subject that no longer exists keeps its reference as the only name.
    title: subject?.title ?? item.ref,
    ...(subject?.sender && { sender: subject.sender }),
    on_canvas: item.state === 'canvas',
    pinned: item.pinned,
    ...(item.set !== null && { set: item.set }),
    ...(context.selected === item.id && { selected: true }),
    ...placed(context, item),
    views: views(item),
  };
}

export function counts({ items, screen }: Presentation): NonNullable<CanvasResult['counts']> {
  const onCanvas = items.filter((item) => item.state === 'canvas');
  const shelf = onCanvas.filter((item) => item.views[screen]?.shelved).length;
  return {
    canvas: onCanvas.length - shelf,
    inbox: items.filter((item) => item.state === 'inbox').length,
    shelf,
  };
}
