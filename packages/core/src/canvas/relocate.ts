/** What keeps items in the fields of their topics without a command of anyone. */
import type { CanvasItemId, DatabasePort } from '../contracts';
import { Fields } from './fields';
import { loggedTopic, noteTopics } from './history';
import { loadItems, saveItem, type Item } from './items';
import { changesOf, type Change } from './log';
import type { CanvasPorts } from './ports';
import type { Run } from './targets';

interface Relocation {
  action: 'receive' | 'topic';
  input: object;
  changes: Change[];
}

const inTopics = (changes: Change[], topic: string) =>
  changes.map((change) => ({ ...change, topic }));

/** The topic and area of an item as filed now, to see what a correction changes. */
export function filedAs(fields: Fields, { ref }: Item): string {
  const { topic, area } = fields.subject(ref) ?? {};
  return JSON.stringify([topic ?? '', area ?? '']);
}

export const filedAll = ({ items, fields }: Run) =>
  new Map(items.map((item) => [item.id, filedAs(fields, item)]));

/**
 * Takes an item to its topic after what it shows changed. In another topic it takes the first gap
 * there. One that waits again takes a gap where its place is held by now. No other item moves.
 */
export function relocate(
  ports: CanvasPorts,
  folder: string,
  { items, item }: { items: readonly Item[]; item: Item },
  back: boolean,
): Relocation | undefined {
  const fields = new Fields((ref) => ports.subject(folder, ref));
  const topic = fields.topic(item);
  const was = loggedTopic(ports.db, folder, item.id);
  const switched = was !== undefined && was !== topic;
  const before = structuredClone(item);
  const crowded = () => back && fields.crowded(items, item);
  if (fields.homeless(item) || (fields.holds(item) && (switched || crowded())))
    fields.settle(items, item);
  const changes = changesOf(before, item);
  if (switched) {
    // The change of topic itself: it names the item, also where its place stays the same.
    const here = {
      item: item.id,
      property: 'on_canvas',
      from: item.state,
      to: item.state,
    } as const;
    const named = [here, ...changes];
    return { action: 'topic', input: { from: was, to: topic }, changes: inTopics(named, topic) };
  }
  if (!changes.length) return;
  return { action: 'receive', input: { ref: item.ref }, changes: inTopics(changes, topic) };
}

/**
 * Once after an update: notes in old log entries the topic that each item is in now, and gives
 * what waits without a place one. A second run finds nothing to do.
 */
export function adopt(ports: CanvasPorts, folder: string, now: string): Change[] {
  const fields = new Fields((ref) => ports.subject(folder, ref));
  const rows = ports.db.query('SELECT id,ref FROM canvas_items WHERE folder=?').all(folder) as {
    id: CanvasItemId;
    ref: string;
  }[];
  const topics = new Map(rows.map(({ id, ref }) => [id, fields.topic({ ref } as Item)]));
  noteTopics(ports.db, folder, (id) => topics.get(id) ?? '');
  const items = loadItems(ports.db, folder);
  return items.flatMap((item) => {
    if (!fields.homeless(item)) return [];
    const before = structuredClone(item);
    fields.settle(items, item);
    saveItem(ports.db, folder, item, now);
    return inTopics(changesOf(before, item), fields.topic(item));
  });
}

/** The folders that have something on their canvas, or had it, which undo may bring back. */
export function canvasFolders(db: DatabasePort): string[] {
  const rows = db.query('SELECT DISTINCT folder FROM canvas_items').all() as { folder: string }[];
  return rows.map(({ folder }) => folder);
}
