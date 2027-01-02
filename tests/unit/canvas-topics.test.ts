/** Every topic is a field of its own: places in it, changes of topic and what was answered. */
import { expect, test } from 'bun:test';
import type { CanvasItem, DecisionPut, DocumentPut } from '@ovh/core/contracts';
import { canvas, desk, rect, user } from './canvas-helper';

const author = { principal: 'planner', name: 'planner' };
const question: DecisionPut = {
  key: 'tiles',
  form: 'choice',
  question: 'Which tiles?',
  options: [
    { id: 'A', label: 'Grey' },
    { id: 'B', label: 'White' },
  ],
};

function home(on = true) {
  const made = canvas();
  let preview = on;
  made.store.workspace.followPreview(() => preview);
  const { decisions, documents } = made.store.workspace;
  const put = (key: string, extra: Partial<DecisionPut> = {}) =>
    decisions.put('/project', { ...question, key, question: `${key}?`, ...extra }, author).decision
      .id;
  const sheet = (input: Partial<DocumentPut>) =>
    documents.put('/project', { text: 'Text', series: 'brief', edition: '1', ...input }, author)
      .document.id;
  let requests = 0;
  const answer = (id: string) =>
    decisions.answer('/project', id, {
      revision: decisions.get('/project', id).revision,
      kind: 'answer',
      option_ids: ['A'],
      request_id: `answer-${++requests}`,
    });
  const reject = (id: string) => {
    const { answer: entry, revision } = decisions.get('/project', id, author);
    const report = { kind: 'rejected' as const, entry: entry!.seq, revision, text: 'Again' };
    decisions.report('/project', id, report, author);
  };
  const list = () => made.run({ action: 'list' }, user);
  const of = (ref: string) => list().items.find((item) => item.ref === ref)!;
  const at = (ref: string) => rect(of(ref));
  return {
    ...made,
    put,
    sheet,
    answer,
    reject,
    list,
    of,
    at,
    preview: (enabled: boolean) => void (preview = enabled),
  };
}

const place = (x: number, y: number, w = 32, h = 18) => ({ x, y, w, h });

/** Pairs of items of one topic whose places cover each other. */
function overlaps(items: CanvasItem[]): string[] {
  const held = items.filter((item) => !item.settled && desk(item)?.x !== undefined);
  return held.flatMap((a) =>
    held
      .filter((b) => {
        const [p, q] = [desk(a), desk(b)];
        return (
          a.id < b.id &&
          (a.topic ?? '').toLowerCase() === (b.topic ?? '').toLowerCase() &&
          p.x! < q.x! + q.w! &&
          q.x! < p.x! + p.w! &&
          p.y! < q.y! + q.h! &&
          q.y! < p.y! + p.h!
        );
      })
      .map((b) => `${a.number} ${b.number}`),
  );
}

test('what arrives takes a place in its topic and stays in the inbox', () => {
  const { put, sheet, text, at, list, of, wait } = home();
  const kitchen = [1, 2, 3, 4].map((key) => put(`k${key}`, { topic: 'Kitchen' }));
  const garden = put('g', { topic: 'Garden', area: 'House' });
  wait(1000);
  const brief = sheet({ topic: 'garden' });
  const plain = put('p');
  const draft = text();
  expect(kitchen.map(at)).toEqual([place(0, 0), place(32, 0), place(64, 0), place(0, 18)]);
  expect([at(garden), at(brief), at(plain)]).toEqual([place(0, 0), place(32, 0), place(0, 0)]);
  expect(of(draft).views).toEqual([]);
  expect(of(garden)).toMatchObject({ topic: 'Garden', area: 'House', on_canvas: false });
  // A sheet without an area takes the one that its topic was last used with.
  expect(of(brief)).toMatchObject({ topic: 'garden', area: 'House' });
  expect(of(garden).where).toBeUndefined();
  expect(list().topics).toEqual([{ topic: 'Kitchen' }, { topic: 'Garden', area: 'House' }]);
});

test('60 items in 15 topics cover nothing, opened or not', () => {
  const { put, run, list } = home();
  const ids = Array.from({ length: 60 }, (_, index) =>
    put(`q${index}`, { topic: `Topic ${index % 15}` }),
  );
  ids.filter((_, index) => index % 3 === 0).forEach((ref) => run({ action: 'open', ref }, user));
  const { items, topics } = list();
  expect(items).toHaveLength(60);
  expect(items.every((item) => desk(item)?.x !== undefined)).toBe(true);
  expect(overlaps(items)).toEqual([]);
  expect(topics).toHaveLength(15);
});

test('a move, a resize or a tile opens what waits, as one command with one undo', () => {
  const { put, run, of, at } = home();
  const commands = [
    { action: 'move', item: 1, x: 40, y: 20 },
    { action: 'resize', item: 1, w: 50, h: 30 },
    { action: 'tile', item: 1, zone: 'left' },
  ] as const;
  const id = put('a', { topic: 'Kitchen' });
  for (const command of commands) {
    expect(run(command, user).items).toMatchObject([{ on_canvas: true }]);
    run({ action: 'undo' }, user);
    expect([of(id).on_canvas, at(id)]).toEqual([false, place(0, 0)]);
  }
});

test('a change of topic is a step of its own that moves nothing else', () => {
  const { put, run, at, of, list, store } = home();
  const { decisions } = store.workspace;
  const ids = ['a', 'b', 'c'].map((key) => put(key, { topic: 'Kitchen' }));
  const there = put('d', { topic: 'Garden' });
  run({ action: 'open', ref: ids[1]! }, user);
  const { seq } = list();
  const before = [at(ids[0]!), at(ids[2]!), at(there)];
  put('b', { topic: 'Garden' });
  expect(of(ids[1]!)).toMatchObject({ topic: 'Garden', on_canvas: true });
  expect(at(ids[1]!)).toEqual(place(32, 0));
  expect([at(ids[0]!), at(ids[2]!), at(there)]).toEqual(before);
  expect(run({ action: 'list', since: seq }, user).changes).toMatchObject([
    { action: 'topic', author: 'planner', items: [of(ids[1]!).id] },
  ]);
  // The same question: the new topic asks for no new answer.
  expect(decisions.get('/project', ids[1]!).revision).toBe(1);
  // Also where the place stays the same the step is noted.
  put('a', { topic: 'Bathroom' });
  expect(at(ids[0]!)).toEqual(place(0, 0));
  expect(run({ action: 'list', since: seq }, user).changes).toHaveLength(2);
});

test('undo and the restore of a tile leave a place from another topic and say so', () => {
  const { put, run, at, of } = home();
  const id = put('a', { topic: 'Kitchen' });
  put('b', { topic: 'Garden' });
  run({ action: 'move', item: 1, x: 64, y: 36 }, user);
  run({ action: 'tile', item: 1, zone: 'right' }, user);
  put('a', { topic: 'Garden' });
  const here = at(id);
  const conflict = { item: of(id).id, number: 1, by: 'planner' };
  const restored = run({ action: 'tile', item: 1, restore: true }, user);
  expect(restored.conflicts).toEqual([{ ...conflict, property: 'place' }]);
  expect(at(id)).toEqual(here);
  expect(run({ action: 'undo' }, user).conflicts).toContainEqual({
    ...conflict,
    property: 'place',
  });
  expect(at(id)).toEqual(here);
  expect(of(id).topic).toBe('Garden');
});

test('undo of a closing after a change of topic brings the item back into a gap', () => {
  const { put, run, at, of, list } = home();
  const id = put('a', { topic: 'Kitchen' });
  const there = put('b', { topic: 'Garden' });
  run({ action: 'close', item: 1 }, user);
  put('a', { topic: 'Garden' });
  // Closed, it is no item; another topic asks nothing new.
  expect(list().items.map(({ ref }) => ref)).toEqual([there]);
  const result = run({ action: 'undo' }, user);
  expect(result.conflicts).toMatchObject([{ property: 'place', number: 1 }]);
  expect([of(id).topic, at(id)]).toEqual(['Garden', place(32, 0)]);
});

test('tiles after a change of topic have a history of their own', () => {
  const { put, run, at } = home();
  const id = put('a', { topic: 'Kitchen' });
  run({ action: 'tile', item: 1, zone: 'left' }, user);
  put('a', { topic: 'Garden' });
  const here = at(id);
  run({ action: 'tile', item: 1, zone: 'right' }, user);
  expect(run({ action: 'tile', item: 1, restore: true }, user).conflicts).toBeUndefined();
  expect(at(id)).toEqual(here);
  // Back in the first topic, its earlier stay is no part of the tiles that follow.
  put('a', { topic: 'Kitchen' });
  const back = at(id);
  run({ action: 'tile', item: 1, zone: 'bottom' }, user);
  run({ action: 'tile', item: 1, restore: true }, user);
  expect(at(id)).toEqual(back);
});

test('undo of shelving after a change of topic brings the item into a gap', () => {
  const { put, run, at } = home();
  const id = put('a', { topic: 'Kitchen' });
  put('b', { topic: 'Garden' });
  run({ action: 'open', item: 1 }, user);
  run({ action: 'shelve', item: 1 }, user);
  put('a', { topic: 'Garden' });
  const result = run({ action: 'undo' }, user);
  expect(result.conflicts).toMatchObject([{ property: 'place', number: 1 }]);
  expect(at(id)).toEqual(place(32, 0));
});

test('what was answered holds no place and takes a gap when it waits again', () => {
  const { put, answer, reject, run, at, of, list } = home();
  const first = put('a', { topic: 'Kitchen' });
  run({ action: 'open', ref: first }, user);
  answer(first);
  expect(of(first)).toMatchObject({ settled: true, on_canvas: true });
  expect(of(first).where).toBeUndefined();
  expect(list().counts).toEqual({ canvas: 0, inbox: 0, shelf: 0 });
  const next = put('b', { topic: 'Kitchen' });
  expect(at(next)).toEqual(place(0, 0));
  reject(first);
  expect(of(first).settled).toBeUndefined();
  expect([at(first), at(next)]).toEqual([place(32, 0), place(0, 0)]);
  // The log kept the item, so that undo still reaches it.
  run({ action: 'undo' }, user);
  expect(of(first).on_canvas).toBe(false);
});

test('a series waits in one place until all of its decisions are answered', () => {
  const { put, answer, of, at } = home();
  const series = { key: 'mails', edition: '1', title: 'Mails' };
  const first = put('a', { series, topic: 'Office' });
  const second = put('b', { series });
  expect(at('mails#1')).toEqual(place(0, 0));
  answer(first);
  expect(of('mails#1')).toMatchObject({ topic: 'Office' });
  expect(of('mails#1').settled).toBeUndefined();
  answer(second);
  expect(of('mails#1').settled).toBe(true);
  const next = put('c', { topic: 'Office' });
  put('d', { series, topic: 'Office' });
  expect([at(next), at('mails#1')]).toEqual([place(0, 0), place(32, 0)]);
});

test('a sheet follows the topic of its new content and of its next edition', () => {
  const { sheet, put, at } = home();
  put('a', { topic: 'Garden' });
  const first = sheet({ topic: 'Kitchen' });
  expect(at(first)).toEqual(place(0, 0));
  sheet({ topic: 'Garden' });
  expect(at(first)).toEqual(place(32, 0));
  const next = sheet({ topic: 'Bathroom', edition: '2', text: 'New' });
  expect(at(next)).toEqual(place(0, 0));
});

test('across topics a set shifts alike, beside takes a gap and swap says why not', () => {
  const { put, run, at } = home();
  const a = put('a', { topic: 'Kitchen' });
  const b = put('b', { topic: 'Garden' });
  const c = put('c', { topic: 'Garden' });
  for (const ref of [a, b, c]) run({ action: 'open', ref }, user);
  run({ action: 'group', items: [1, 2], name: 'plan' }, user);
  run({ action: 'move', set: 'plan', x: 10, y: 20 }, user);
  expect([at(a), at(b)]).toEqual([place(10, 20), place(10, 20)]);
  expect(() => run({ action: 'swap', items: [1, 2] }, user)).toThrow(
    'each topic has its own places: Item 1 is in Kitchen, Item 2 in Garden',
  );
  run({ action: 'move', item: 1, beside: 3 }, user);
  expect(at(a)).toEqual(place(0, 0));
  run({ action: 'move', item: 1, x: 10, y: 20 }, user);
  run({ action: 'open', item: 1, beside: 3 }, user);
  expect(at(a)).toEqual(place(10, 20));
});

test('tidy with an item arranges only its topic', () => {
  const { put, run, at } = home();
  const a = put('a', { topic: 'Kitchen' });
  const b = put('b', { topic: 'Garden' });
  run({ action: 'move', item: 1, x: 40, y: 20 }, user);
  run({ action: 'move', item: 2, x: 40, y: 20 }, user);
  run({ action: 'tidy', item: 1 }, user);
  expect([at(a), at(b)]).toEqual([place(0, 0), place(40, 20)]);
});

test('a tile fills a page of its topic from the row of the item and does not drift', () => {
  const { put, run, at } = home();
  const id = put('a', { topic: 'Kitchen' });
  for (const key of ['b', 'c', 'd']) put(key, { topic: 'Kitchen' });
  run({ action: 'move', item: 1, x: 0, y: 36 }, user);
  run({ action: 'tile', item: 1, zone: 'bottom' }, user);
  expect(at(id)).toEqual(place(0, 63, 96, 27));
  run({ action: 'tile', item: 1, zone: 'top' }, user);
  expect(at(id)).toEqual(place(0, 36, 96, 27));
});

test('the start gives what waits without a place one, and a second start changes nothing', () => {
  const { put, run, sheet, text, db, store, of, at, answer, list } = home();
  const kitchen = ['a', 'b'].map((key) => put(key, { topic: 'Kitchen' }));
  const done = put('c', { topic: 'Kitchen' });
  const brief = sheet({ topic: 'Garden' });
  const draft = text();
  run({ action: 'open', ref: kitchen[0]! }, user);
  run({ action: 'move', item: 1, x: 10, y: 5 }, user);
  answer(done);
  // As an earlier version stored it: no topic in the log and no place for what waits.
  db.query(
    `UPDATE canvas_commands SET changes=(SELECT json_group_array(json_remove(value,'$.topic'))
      FROM json_each(changes))`,
  ).run();
  db.query(
    `DELETE FROM canvas_views WHERE item_id IN (SELECT id FROM canvas_items WHERE on_canvas=0)`,
  ).run();
  const opened = at(kitchen[0]!);
  store.workspace.canvas.adopt();
  expect(at(kitchen[0]!)).toEqual(opened);
  expect([at(kitchen[1]!), at(brief)]).toEqual([place(42, 0), place(0, 0)]);
  expect([of(draft).views, of(done).views]).toEqual([[], []]);
  expect(overlaps(list().items)).toEqual([]);
  const stored = () =>
    ['canvas_items', 'canvas_views', 'canvas_commands'].map((table) =>
      db.query(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    );
  const once = stored();
  store.workspace.canvas.adopt();
  expect(stored()).toEqual(once);
  // The old entries now count for the topic of the takeover.
  put('a', { topic: 'Garden' });
  expect(run({ action: 'undo' }, user).conflicts).toMatchObject([{ property: 'place' }]);
});

test('with the preview off a change of topic still keeps the fields apart', () => {
  const { put, preview, at } = home();
  put('a', { topic: 'Garden' });
  const id = put('b', { topic: 'Kitchen' });
  preview(false);
  put('b', { topic: 'Garden' });
  expect(at(id)).toEqual(place(32, 0));
});

test('a phone opens what has a place without putting it into the shelf of the desk', () => {
  const { put, run, of } = home();
  const id = put('a', { topic: 'Kitchen' });
  run({ action: 'open', ref: id, class: 'phone' }, user);
  expect(desk(of(id)).shelved).toBe(false);
});

test('two questions that wait unopened in their places trade them in one step', () => {
  const { put, run, of, at } = home();
  const first = put('grout', { topic: 'Kitchen' });
  const second = put('sink', { topic: 'Kitchen' });
  expect([of(first).on_canvas, of(second).on_canvas]).toEqual([false, false]);

  run({ action: 'swap', items: [1, 2] }, user);
  expect([at(first), at(second)]).toEqual([place(32, 0), place(0, 0)]);
  expect([of(first).on_canvas, of(second).on_canvas]).toEqual([true, true]);

  run({ action: 'undo' }, user);
  expect([at(first), at(second)]).toEqual([place(0, 0), place(32, 0)]);
  expect([of(first).on_canvas, of(second).on_canvas]).toEqual([false, false]);
});
