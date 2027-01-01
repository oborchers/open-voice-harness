import { expect, test } from 'bun:test';
import type { CanvasItem } from '@ovh/core/contracts';
import { agent, canvas, desk, rect, shown, user } from './canvas-helper';

const chief = { principal: 'chief', user: false };
const conflicts = (result: { conflicts?: { property: string; by: string }[] }) =>
  result.conflicts?.map(({ property, by }) => [property, by]);

test('undo of an agent takes back only its place after the user changed the size', () => {
  const { run, open, item } = canvas();
  open(user);
  run({ action: 'move', item: 1, x: 40, y: 10, sender: 'planner' });
  run({ action: 'resize', item: 1, w: 30, h: 20 }, user);
  const result = run({ action: 'undo', by: 'planner' }, user);
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 30, h: 20 });
  expect(result.conflicts).toBeUndefined();
});

test('a place that comes back beside a larger size stays inside the grid', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'move', item: 1, x: 60, y: 24 });
  run({ action: 'move', item: 1, x: 0, y: 0 });
  run({ action: 'resize', item: 1, w: 80, h: 40 }, user);
  run({ action: 'undo', by: 'agent' }, user);
  expect(rect(item(1))).toEqual({ x: 16, y: 14, w: 80, h: 40 });
});

test('a look at the phone asks the phone, not the desk', () => {
  const { run, store, open } = canvas();
  const opened = open(user, { class: 'phone' });
  const heard: unknown[] = [];
  store.workspace.subscribe((event) => heard.push(event.data));
  run({ action: 'enlarge', item: opened.number!, screen: 'phone' });
  run({ action: 'focus', item: opened.number!, class: 'phone' });
  expect(heard).toEqual([
    { action: 'enlarge', screen: 'phone', item: opened.id },
    { action: 'focus', screen: 'phone', item: opened.id },
  ]);
  expect(() => run({ action: 'focus', item: opened.number!, screen: 'call' })).toThrow('shelf');
});

test('a property that somebody else changed later stays and is named', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'tile', item: 1, zone: 'right' });
  run({ action: 'resize', item: 1, h: 20 }, user);
  const result = run({ action: 'undo', by: 'agent' }, user);
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 48, h: 20 });
  expect(result.conflicts).toEqual([
    { item: item(1).id, number: 1, property: 'size', by: 'operator' },
  ]);
});

test('undo steps back through the history and redo forward again', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'move', item: 1, x: 10, y: 5 });
  run({ action: 'resize', item: 1, w: 50, h: 40 });
  run({ action: 'undo' });
  run({ action: 'undo' });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  run({ action: 'undo' });
  expect(run({ action: 'list' }).items).toEqual([]);
  expect(() => run({ action: 'undo' })).toThrow('nothing to take back');
  run({ action: 'redo' });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  run({ action: 'redo' });
  run({ action: 'redo' });
  expect(rect(item(1))).toEqual({ x: 10, y: 5, w: 50, h: 40 });
  expect(() => run({ action: 'redo' })).toThrow('nothing to redo');
});

test('redo ends when something new was arranged, not when something arrived', () => {
  const { run, open, item, store, text } = canvas();
  open();
  run({ action: 'move', item: 1, x: 10, y: 5 });
  run({ action: 'undo' });
  store.workspace.canvas.receive('/project', agent, text());
  run({ action: 'redo' });
  expect(rect(item(1))).toMatchObject({ x: 10, y: 5 });
  run({ action: 'undo' });
  run({ action: 'pin', items: [1] });
  expect(() => run({ action: 'redo' })).toThrow('nothing to redo');
});

test('redo takes back the latest undo, also one that changed nothing', () => {
  const { run, open } = canvas();
  open(user);
  run({ action: 'move', item: 1, x: 10, y: 5 });
  run({ action: 'undo', by: 'operator' });
  // The window is gone, so taking back its move changes nothing that anyone sees.
  run({ action: 'undo' });
  run({ action: 'redo' });
  expect(run({ action: 'list' }).items).toEqual([]);
  run({ action: 'redo' });
  expect(run({ action: 'list' }).items).toHaveLength(1);
});

test('undo since takes back what others did and keeps what the caller did later', () => {
  const { run, open, item } = canvas();
  open(user);
  open(user);
  const { seq } = run({ action: 'list' });
  run({ action: 'move', item: 1, x: 5, y: 20 });
  run({ action: 'pin', items: [2] }, chief);
  run({ action: 'move', item: 1, x: 10, y: 22 }, chief);
  run({ action: 'fold', items: [2] }, user);
  const result = run({ action: 'undo', since: seq }, user);
  expect(rect(item(1))).toMatchObject({ x: 0, y: 0 });
  expect(item(2).pinned).toBe(false);
  expect(desk(item(2)).folded).toBe(true);
  expect(result.conflicts).toBeUndefined();
  expect(() => run({ action: 'undo', since: seq }, user)).toThrow('nothing to take back');
  run({ action: 'redo' }, user);
  expect(rect(item(1))).toMatchObject({ x: 10, y: 22 });
  expect(item(2).pinned).toBe(true);
});

test('undo by name takes the latest command of that author only', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'move', item: 1, x: 5, y: 5, sender: 'planner' });
  run({ action: 'move', item: 1, x: 9, y: 9, sender: 'writer' });
  const result = run({ action: 'undo', by: 'planner' });
  expect(rect(item(1))).toMatchObject({ x: 9, y: 9 });
  expect(conflicts(result)).toEqual([['place', 'writer']]);
  expect(() => run({ action: 'undo', by: 'nobody' })).toThrow('nothing to take back');
});

test('undo brings a closed item back with its number', () => {
  const { run, open, item } = canvas();
  const first = open();
  run({ action: 'close', item: 1 });
  run({ action: 'undo' });
  expect(item(1)).toMatchObject({ ref: first.ref, on_canvas: true });
});

test('a number that another item took since is not shared', () => {
  const { run, open, item } = canvas();
  const first = open(user);
  run({ action: 'close', item: 1 }, chief);
  open(user);
  const result = run({ action: 'undo', by: 'chief' }, user);
  expect(result.conflicts).toBeUndefined();
  expect(item(first.ref)).toMatchObject({ number: 2, on_canvas: true });
});

test('a closed item that was opened again is not brought back twice', () => {
  const { run, open } = canvas();
  const first = open(user);
  run({ action: 'close', item: 1 }, chief);
  run({ action: 'open', ref: first.ref }, user);
  const result = run({ action: 'undo', by: 'chief' }, user);
  expect(conflicts(result)).toEqual([['on_canvas', 'operator']]);
  expect(run({ action: 'list' }).items).toHaveLength(1);
});

test('undo of shelve others returns the windows and keeps what others did since', () => {
  const { run, open, item } = canvas();
  open();
  open();
  open();
  run({ action: 'shelve', item: 1, others: true }, user);
  run({ action: 'zoom', item: 2, percent: 150 });
  run({ action: 'close', item: 3 });
  const result = run({ action: 'undo', by: 'operator' }, user);
  expect(desk(item(2))).toMatchObject({ shelved: false, zoom: 150 });
  expect(run({ action: 'list' }).items).toHaveLength(2);
  expect(result.conflicts).toBeUndefined();
});

test('undo of an opening keeps a window whose closing or arrival somebody else owns', () => {
  const { run, store, text, item } = canvas();
  const ref = text();
  store.workspace.canvas.receive('/project', agent, ref);
  run({ action: 'open', ref }, user);
  run({ action: 'undo' }, user);
  expect(item(ref)).toMatchObject({ on_canvas: false, number: 1 });
  expect(item(ref).where).toBeUndefined();
  run({ action: 'redo' }, user);
  expect(rect(item(ref))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
});

test('a request key makes a repeated undo answer as the first time', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'move', item: 1, x: 10, y: 5 });
  run({ action: 'move', item: 1, x: 20, y: 5 });
  const command = { action: 'undo', request_id: 'u1' } as const;
  expect(run(command)).toEqual(run(command));
  expect(rect(item(1))).toMatchObject({ x: 10, y: 5 });
});

test('tile fills a zone and restore returns to the size from before the first tile', () => {
  const { run, open, item } = canvas();
  open();
  open();
  run({ action: 'fold', items: [1] });
  const other = rect(item(2));
  run({ action: 'tile', item: 1, zone: 'left' });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 48, h: 54 });
  expect(desk(item(1)).folded).toBe(false);
  expect(item(2).covered_by).toBe(1);
  expect(rect(item(2))).toEqual(other);
  run({ action: 'tile', item: 1, zone: 'bottom_right' });
  expect(rect(item(1))).toEqual({ x: 48, y: 27, w: 48, h: 27 });
  run({ action: 'tile', item: 1, zone: 'center' });
  expect(rect(item(1))).toEqual({ x: 24, y: 14, w: 48, h: 27 });
  run({ action: 'tile', item: 1, restore: true });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  expect(() => run({ action: 'tile', item: 1, restore: true })).toThrow('no size from before');
  expect(() => run({ action: 'tile', item: 2, restore: true })).toThrow('no size from before');
  expect(() => run({ action: 'tile', item: 1 })).toThrow('one of zone and restore');
});

test('restore goes no further back than a change by hand before the tile', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'tile', item: 1, zone: 'all' });
  run({ action: 'resize', item: 1, w: 20, h: 20 });
  run({ action: 'tile', item: 1, zone: 'right_third' });
  run({ action: 'tile', item: 1, restore: true });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 20, h: 20 });
});

test('swap exchanges places and sizes of two windows', () => {
  const { run, open, item } = canvas();
  open();
  open();
  run({ action: 'resize', item: 2, w: 20, h: 12 });
  const [one, two] = [rect(item(1)), rect(item(2))];
  run({ action: 'swap', items: [1, 2] });
  expect([rect(item(1)), rect(item(2))]).toEqual([two, one]);
  expect(() => run({ action: 'swap', items: [1, 1] })).toThrow('two different items');
});

test('zoom takes a percentage, a step or a relative change and stays in its range', () => {
  const { run, open, item } = canvas();
  open();
  const zoom = () => desk(item(1)).zoom;
  run({ action: 'zoom', item: 1, percent: 150 });
  run({ action: 'zoom', item: 1, by_percent: 20 });
  expect(zoom()).toBe(180);
  run({ action: 'zoom', item: 1, step: 1 });
  expect(zoom()).toBe(200);
  run({ action: 'zoom', item: 1, step: -1 });
  expect(zoom()).toBe(175);
  run({ action: 'zoom', item: 1, by_percent: -90 });
  expect(zoom()).toBe(75);
  run({ action: 'zoom', item: 1, step: -1 });
  expect(zoom()).toBe(75);
  run({ action: 'zoom', item: 1, percent: 300 });
  run({ action: 'zoom', item: 1, step: 1 });
  expect(zoom()).toBe(300);
  expect(() => run({ action: 'zoom', item: 1 })).toThrow('one of percent, step and by_percent');
});

test('a set moves as one, keeps its layout and can be opened, shelved and dissolved', () => {
  const { run, open, item } = canvas();
  open();
  open();
  open();
  run({ action: 'group', items: [1, 2], name: 'campaign' });
  expect(item(1).set).toBe('campaign');
  run({ action: 'move', set: 'campaign', y: 24 });
  expect([rect(item(1)), rect(item(2))]).toMatchObject([
    { x: 0, y: 24 },
    { x: 36, y: 24 },
  ]);
  run({ action: 'move', set: 'campaign', edge: 'right' });
  expect([rect(item(1)).x, rect(item(2)).x]).toEqual([24, 60]);
  expect(() => run({ action: 'move', set: 'campaign', beside: 1 })).toThrow('neighbor that stays');
  run({ action: 'move', set: 'campaign', beside: 3 });
  expect(rect(item(2)).x! - rect(item(1)).x!).toBe(36);
  run({ action: 'shelve', set: 'campaign' });
  expect(() => run({ action: 'move', set: 'campaign', x: 0 })).toThrow('No window of set');
  run({ action: 'open', set: 'campaign' }, user);
  expect(shown(run({ action: 'list' }))).toHaveLength(3);
  run({ action: 'ungroup', items: [1] });
  expect([item(1).set, item(2).set]).toEqual([undefined, 'campaign']);
  run({ action: 'ungroup', name: 'campaign' });
  expect(item(2).set).toBeUndefined();
  expect(() => run({ action: 'ungroup', name: 'campaign' })).toThrow('no set');
  expect(() => run({ action: 'group', items: [1] })).toThrow('needs name');
  run({ action: 'undo' });
  expect(item(2).set).toBe('campaign');
});

test('opening a set does not push its own windows into the shelf', () => {
  const { run, open } = canvas();
  open();
  open();
  run({ action: 'group', items: [1, 2], name: 'campaign' });
  run({ action: 'resize', item: 1, w: 96, h: 54 });
  run({ action: 'shelve', items: [1, 2] });
  const other = open();
  run({ action: 'resize', item: other.number!, w: 96, h: 54 });
  run({ action: 'open', set: 'campaign' }, user);
  const visible = shown(run({ action: 'list' })).map(({ number }) => number);
  expect(visible).toContain(1);
});

test('a set acts on those of its members that are on the canvas', () => {
  const { run, open, store, text, item, db } = canvas();
  open();
  const ref = text();
  store.workspace.canvas.receive('/project', agent, ref);
  db.query("UPDATE canvas_items SET set_name='campaign'").run();
  run({ action: 'pin', set: 'campaign' });
  expect([item(1).pinned, item(ref).pinned]).toEqual([true, false]);
  expect(() => run({ action: 'fold', items: [item(ref).number!] })).toThrow('in the inbox');
  run({ action: 'unpin', set: 'campaign' });
  expect(item(1).pinned).toBe(false);
});

const overlapping = (items: CanvasItem[]) =>
  items.filter((a) =>
    items.some((b) => {
      const [p, q] = [rect(a), rect(b)];
      return (
        a.id !== b.id &&
        p.x! < q.x! + q.w! &&
        q.x! < p.x! + p.w! &&
        p.y! < q.y! + q.h! &&
        q.y! < p.y! + p.h!
      );
    }),
  );

test('tidy lays unpinned windows side by side and leaves pinned ones', () => {
  const { run, open, item } = canvas();
  for (let next = 0; next < 4; next++) open();
  for (const number of [2, 3, 4]) run({ action: 'move', item: number, x: 0, y: 0 });
  run({ action: 'move', item: 1, x: 30, y: 10 });
  run({ action: 'pin', items: [1] });
  const pinned = rect(item(1));
  run({ action: 'tidy' });
  expect(rect(item(1))).toEqual(pinned);
  expect(overlapping(shown(run({ action: 'list' })))).toEqual([]);
  run({ action: 'resize', item: 2, w: 12, h: 8 });
  run({ action: 'unpin', items: [1] });
  run({ action: 'close', items: [3, 4] });
  run({ action: 'tidy', sizes: 'default' });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  expect(rect(item(2))).toMatchObject({ w: 36, h: 30 });
  expect(overlapping(shown(run({ action: 'list' })))).toEqual([]);
});

test('tidy shrinks windows and then shelves the longest unused one but never the selected', () => {
  const { run, open, item, wait } = canvas();
  open();
  open();
  run({ action: 'tile', item: 1, zone: 'all' });
  wait(1000);
  run({ action: 'move', item: 2, x: 0, y: 0 }, user);
  run({ action: 'tidy' });
  expect(shown(run({ action: 'list' }))).toHaveLength(2);
  expect(overlapping(shown(run({ action: 'list' })))).toEqual([]);
  run({ action: 'tile', item: 1, zone: 'all' });
  run({ action: 'pin', items: [1] });
  wait(1000);
  run({ action: 'raise', item: 2 }, user);
  run({ action: 'tidy' });
  expect(desk(item(2)).shelved).toBe(false);
  const third = open();
  run({ action: 'tidy' });
  expect(item(third.number!).on_canvas).toBe(false);
});

test('a pinned window that covers everything sends the others into the shelf', () => {
  const { run, open, item } = canvas();
  open();
  open();
  open();
  run({ action: 'open', ref: 'inbox' });
  run({ action: 'pin', items: [1] });
  run({ action: 'tile', item: 1, zone: 'all' });
  run({ action: 'tidy' });
  expect([desk(item(2)).shelved, desk(item(3)).shelved, desk(item('inbox')).shelved]).toEqual([
    true,
    true,
    true,
  ]);
});

test('tidy counts a fixed window and makes room without moving pinned ones', () => {
  const { run, open, item } = canvas();
  run({ action: 'open', ref: 'inbox' });
  run({ action: 'open', ref: 'sessions' });
  while (open().on_canvas);
  run({ action: 'pin', items: ['inbox'] });
  const kept = rect(item('inbox'));
  const wanted = open(user);
  expect(wanted.on_canvas).toBe(true);
  run({ action: 'tidy' });
  expect(rect(item('inbox'))).toEqual(kept);
  expect(overlapping(shown(run({ action: 'list' })))).toEqual([]);
  run({ action: 'unpin', items: ['inbox'] });
  run({ action: 'tidy', sizes: 'default' });
  expect(overlapping(shown(run({ action: 'list' })))).toEqual([]);
});

test('looks at the canvas are announced, not stored and not undone', () => {
  const { run, open, store, item, text, db } = canvas();
  const heard: unknown[] = [];
  open();
  store.workspace.subscribe((event) => heard.push([event.type, event.data]));
  const { seq } = run({ action: 'list' });
  const { id } = item(1);
  run({ action: 'focus', item: 1 });
  run({ action: 'focus' });
  run({ action: 'enlarge', item: 1, screen: 'phone' });
  run({ action: 'restore', item: 1 });
  run({ action: 'restore' });
  run({ action: 'overview' });
  run({ action: 'overview', show: false });
  expect(heard).toEqual([
    ['canvas.present', { action: 'focus', screen: 'desk', item: id }],
    ['canvas.present', { action: 'focus', screen: 'desk' }],
    ['canvas.present', { action: 'enlarge', screen: 'phone', item: id }],
    ['canvas.present', { action: 'restore', screen: 'desk', item: id }],
    ['canvas.present', { action: 'restore', screen: 'desk' }],
    ['canvas.present', { action: 'overview', screen: 'desk', show: true }],
    ['canvas.present', { action: 'overview', screen: 'desk', show: false }],
  ]);
  expect(run({ action: 'list' }).seq).toBe(seq);
  expect(db.query('SELECT count(*) AS n FROM canvas_commands').get()).toEqual({ n: 1 });
  expect(() => run({ action: 'enlarge' })).toThrow('needs item');
  expect(() => run({ action: 'overview', screen: 'phone' })).toThrow('no windows');
  const ref = text();
  store.workspace.canvas.receive('/project', agent, ref);
  expect(() => run({ action: 'focus', item: item(ref).number! })).toThrow('in the inbox');
  run({ action: 'shelve', item: 1 });
  expect(() => run({ action: 'focus', item: 1 })).toThrow('in the shelf');
});

test('the phone pins, zooms and undoes but arranges no windows', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'zoom', item: 1, percent: 200, class: 'phone' }, user);
  run({ action: 'pin', items: [1], class: 'phone' }, user);
  expect(item(1).views.map((view) => [view.class, view.zoom])).toContainEqual(['phone', 200]);
  expect(desk(item(1)).zoom).toBe(100);
  run({ action: 'undo', class: 'phone' }, user);
  expect(item(1).pinned).toBe(false);
  for (const action of ['tidy', 'tile', 'fold', 'group', 'overview'] as const)
    expect(() => run({ action, class: 'phone' }, user)).toThrow('not available on the phone');
});

test('a deleted text leaves the canvas and the log, and no undo brings it back', () => {
  const { run, open, store, session, item } = canvas();
  open();
  const doomed = open();
  run({ action: 'move', item: 2, x: 40, y: 10 });
  run({ action: 'close', item: 2 });
  const artifact = store.artifacts.get(session().id, doomed.ref)!;
  store.deleteArtifact(artifact, 'user');
  expect(run({ action: 'list' }).items).toHaveLength(1);
  run({ action: 'undo' });
  expect(run({ action: 'list' }).items).toEqual([]);
  expect(() => run({ action: 'undo' })).toThrow('nothing to take back');
  store.workspace.canvas.release('/project', doomed.ref);
  expect(() => item(2).ref).toThrow();
});

test('releasing a live item is announced once and releasing nothing is silent', () => {
  const { run, open, store } = canvas();
  const first = open(user);
  const heard: string[] = [];
  store.workspace.subscribe((event) => heard.push(event.type));
  store.workspace.canvas.release('/project', first.ref);
  store.workspace.canvas.release('/project', first.ref);
  store.workspace.canvas.release('/project', 'art_unknown');
  expect(heard).toEqual(['canvas.changed']);
  expect(run({ action: 'list' }).items).toEqual([]);
});
