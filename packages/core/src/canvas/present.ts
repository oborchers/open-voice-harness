import { topicKey, topicsInUse } from '../contracts';
import type {
  CanvasClass,
  CanvasItem,
  CanvasItemId,
  CanvasResult,
  CanvasSent,
  CanvasView,
} from '../contracts';
import type { Fields } from './fields';
import { sizeOf, whereOf } from './grid';
import { rectOf, type Item } from './items';
import { coveredBy } from './layers';

export interface Presentation {
  items: readonly Item[];
  screen: CanvasClass;
  selected: CanvasItemId | undefined;
  fields: Fields;
  /** The topics of decisions and sheets by their key, in the order of their first use. */
  topics: ReturnType<typeof topicsInUse>;
  /** Where an item went with an order. */
  sent(ref: string): CanvasSent | undefined;
}

/** What a model needs of the place of a window. The phone has no windows and so no place. */
function placed({ items, screen, fields }: Presentation, item: Item) {
  const view = item.views[screen];
  const rect = rectOf(item, screen);
  if (item.state !== 'canvas' || !view || view.shelved || !rect || fields.settled(item)) return {};
  const front = coveredBy(items, item, screen, fields);
  return {
    where: whereOf(rect),
    size: sizeOf(rect),
    ...(front?.number != null && { covered_by: front.number }),
  };
}

const views = (item: Item): CanvasView[] =>
  Object.entries(item.views).map(([screen, { hand: _, ...view }]) => ({
    class: screen as CanvasClass,
    ...view,
  }));

/** The topic of an item, and its area: its own, else the one its topic was last used with. */
function subjectOf({ fields, topics }: Presentation, { ref }: Item) {
  const { topic, area } = fields.subject(ref) ?? {};
  const shared = area ?? (topic ? topics.get(topicKey(topic))?.area : undefined);
  return { ...(topic && { topic }), ...(shared && { area: shared }) };
}

/** An item without what says where it stands, which each surface adds for itself. */
export function presentItem(context: Presentation, item: Item): CanvasItem {
  const subject = context.fields.subject(item.ref);
  const kind = subject?.kind ?? 'artifact';
  const sent = context.sent(item.ref);
  return {
    id: item.id,
    ...(item.number === null ? { name: item.ref } : { number: item.number }),
    ref: item.ref,
    kind,
    // A subject that no longer exists keeps its reference as the only name.
    title: subject?.title ?? item.ref,
    ...(subject?.sender && { sender: subject.sender }),
    ...subjectOf(context, item),
    ...(subject?.settled && { settled: true as const }),
    on_canvas: item.state === 'canvas',
    pinned: item.pinned,
    ...(item.set !== null && { set: item.set }),
    ...(context.selected === item.id && { selected: true }),
    ...(sent && { sent }),
    views: views(item),
  };
}

export const present = (context: Presentation, item: Item): CanvasItem => ({
  ...presentItem(context, item),
  ...placed(context, item),
});

/** What is settled is out of sight and counts nowhere. */
export function counts({ items, screen, fields }: Presentation) {
  const waiting = items.filter((item) => !fields.settled(item));
  const onCanvas = waiting.filter((item) => item.state === 'canvas');
  const shelf = onCanvas.filter((item) => item.views[screen]?.shelved).length;
  return {
    canvas: onCanvas.length - shelf,
    inbox: waiting.filter((item) => item.state === 'inbox').length,
    shelf,
  } satisfies NonNullable<CanvasResult['counts']>;
}

/** The topics of these items in the order of their first use. */
export function topicList({ fields, topics }: Presentation, items: readonly Item[]) {
  const named = items.flatMap(({ ref }) => fields.subject(ref)?.topic ?? []);
  const used = new Set(named.map(topicKey));
  // A topic that only a text names follows those of decisions and sheets.
  const all = topicsInUse([...topics.values(), ...named.map((topic) => ({ topic }))]);
  return [...all].filter(([key]) => used.has(key)).map(([, value]) => value);
}
