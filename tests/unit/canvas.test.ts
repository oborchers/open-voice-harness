import { expect, test } from 'bun:test';
import { agent, canvas, desk, numbers, rect, shown, user } from './canvas-helper';

test('open lays each item into a gap and list says what a model needs', () => {
  const { run, open } = canvas();
  const first = open();
  const second = open();
  expect([first.number, second.number]).toEqual([1, 2]);
  expect(rect(first)).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  expect(rect(second)).toEqual({ x: 36, y: 0, w: 36, h: 30 });
  const list = run({ action: 'list' });
  expect(list.items[1]).toMatchObject({
    number: 2,
    title: 'Text 2',
    kind: 'artifact',
    sender: 'planner',
    on_canvas: true,
    pinned: false,
    where: 'top',
    size: 'medium',
  });
  expect(list.items[0]).toMatchObject({ where: 'top left' });
  expect(list.items[0]!.covered_by).toBeUndefined();
  expect(list.counts).toEqual({ canvas: 2, inbox: 0, shelf: 0 });
});

test('a window gets smaller before a sender leaves the item in the inbox', () => {
  const { run, open } = canvas();
  open();
  open();
  expect(rect(open())).toEqual({ x: 72, y: 0, w: 24, h: 20 });
  for (let more = 0; more < 8; more++) open();
  const waiting = open();
  expect(waiting.on_canvas).toBe(false);
  expect(waiting.views).toEqual([]);
  expect(run({ action: 'list' }).counts?.inbox).toBeGreaterThan(0);
  expect(numbers(run({ action: 'list' }))).toContain(waiting.number);
});

test('the user gets a place: the longest unused window goes into the shelf', () => {
  const { run, open, wait } = canvas();
  const windows = [];
  for (let next = open(); next.on_canvas; next = open()) {
    windows.push(next);
    wait(1000);
  }
  // The first window is in use again, so the second is the longest unused one.
  run({ action: 'move', item: windows[0]!.number!, x: 0, y: 0 }, user);
  const opened = open(user);
  expect(opened.on_canvas).toBe(true);
  const list = run({ action: 'list' });
  const shelved = list.items.filter((item) => item.views.some((view) => view.shelved));
  expect(shelved.map((item) => item.number)).toContain(windows[1]!.number);
  expect(shelved.map((item) => item.number)).not.toContain(windows[0]!.number!);
});

test('the active window never leaves to make room', () => {
  const { run, open } = canvas();
  const whole = open();
  run({ action: 'resize', item: whole.number!, w: 96, h: 54 }, user);
  const second = open(user);
  expect(second.on_canvas).toBe(false);
  expect(desk(run({ action: 'list' }).items[0]!).shelved).toBe(false);
});

test('move takes a cell, an edge or a neighbor and stays inside the grid', () => {
  const { run, open, item } = canvas();
  const one = open();
  const two = open();
  run({ action: 'move', item: 1, x: 90, y: 40 });
  expect(rect(item(1))).toEqual({ x: 60, y: 24, w: 36, h: 30 });
  run({ action: 'move', item: 1, edge: 'left' });
  expect(rect(item(1))).toEqual({ x: 0, y: 24, w: 36, h: 30 });
  run({ action: 'move', item: 1, edge: 'top' });
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  run({ action: 'move', item: 1, edge: 'right' });
  run({ action: 'move', item: 1, edge: 'bottom' });
  expect(rect(item(1))).toEqual({ x: 60, y: 24, w: 36, h: 30 });
  run({ action: 'move', item: one.number!, beside: two.number! });
  // No room right of the second window, so the first goes to its left.
  expect(rect(item(1))).toEqual({ x: 0, y: 0, w: 36, h: 30 });
  expect(() => run({ action: 'move', item: 1 })).toThrow('needs x or y');
});

test('beside a window at the edge still finds a place', () => {
  const { run, open, item } = canvas();
  open();
  open();
  run({ action: 'resize', item: 1, w: 96, h: 54 });
  run({ action: 'move', item: 2, beside: 1 });
  expect(rect(item(2))).toEqual({ x: 60, y: 0, w: 36, h: 30 });
});

test('resize takes cells, a factor or the measured height of the content', () => {
  const { run, open, item } = canvas();
  open();
  run({ action: 'resize', item: 1, w: 1 });
  expect(rect(item(1))).toMatchObject({ w: 12, h: 30 });
  run({ action: 'resize', item: 1, h: 99 });
  expect(rect(item(1))).toMatchObject({ w: 12, h: 54 });
  run({ action: 'resize', item: 1, scale: 0.5 });
  expect(rect(item(1))).toMatchObject({ w: 12, h: 27 });
  run({ action: 'resize', item: 1, fit: 200 });
  expect(rect(item(1))).toMatchObject({ w: 12, h: 49 });
  run({ action: 'resize', item: 1, fit: 10 });
  expect(rect(item(1))).toMatchObject({ w: 12, h: 10 });
  run({ action: 'move', item: 1, edge: 'right' });
  run({ action: 'resize', item: 1, w: 40 });
  expect(rect(item(1))).toMatchObject({ x: 56, w: 40 });
  for (const command of [{}, { scale: 2, fit: 3 }, { w: 20, fit: 3 }])
    expect(() => run({ action: 'resize', item: 1, ...command })).toThrow('needs one of');
});

test('raise over keeps the head of the window behind free, lower goes behind', () => {
  const { run, open, item } = canvas();
  open();
  open();
  open();
  run({ action: 'move', item: 2, x: 0, y: 0 });
  expect(item(2).covered_by).toBeUndefined();
  expect(item(1).covered_by).toBe(2);
  run({ action: 'raise', item: 1 });
  expect(item(2).covered_by).toBe(1);
  run({ action: 'raise', item: 2, over: 1 });
  expect(rect(item(2))).toMatchObject({ y: 2, h: 30 });
  expect(item(1).covered_by).toBe(2);
  run({ action: 'raise', item: 3, over: 1 });
  expect(desk(item(3)).z).toBeLessThan(desk(item(2)).z);
  run({ action: 'lower', item: 2 });
  expect(desk(item(2)).z).toBeLessThan(desk(item(1)).z);
  run({ action: 'lower', item: 1, under: 3 });
  expect(desk(item(1)).z).toBeLessThan(desk(item(3)).z);
  expect(() => run({ action: 'raise', item: 1, over: 1 })).toThrow('two different');
});

test('laying one window next to another in the order moves the ones in between', () => {
  const { run, open } = canvas();
  for (let index = 0; index < 3; index++) open();
  const order = () =>
    run({ action: 'list' })
      .items.sort((a, b) => desk(a).z - desk(b).z)
      .map(({ number }) => number);
  run({ action: 'raise', item: 1, over: 2 });
  expect(order()).toEqual([2, 1, 3]);
  run({ action: 'lower', item: 3, under: 1 });
  expect(order()).toEqual([2, 3, 1]);
  run({ action: 'raise', item: 1 });
  expect(order()).toEqual([2, 3, 1]);
  run({ action: 'lower', item: 2 });
  expect(order()).toEqual([2, 3, 1]);
});

test('raise over leaves a window where it is when the head cannot stay free', () => {
  const { run, open, item } = canvas();
  open();
  open();
  run({ action: 'move', item: 1, x: 0, y: 24 });
  run({ action: 'move', item: 2, x: 0, y: 24 });
  run({ action: 'resize', item: 1, h: 8 });
  run({ action: 'move', item: 1, edge: 'bottom' });
  run({ action: 'raise', item: 2, over: 1 });
  expect(rect(item(2))).toMatchObject({ y: 24, h: 30 });
});

test('shelve minimizes, others keeps only the named ones, open brings back', () => {
  const { run, open, item } = canvas();
  open();
  open();
  open();
  run({ action: 'move', item: 2, x: 40, y: 20 });
  const place = rect(item(2));
  expect(run({ action: 'shelve', item: 2 }).counts).toEqual({ canvas: 2, inbox: 0, shelf: 1 });
  expect(item(2).where).toBeUndefined();
  run({ action: 'shelve', item: 2 });
  run({ action: 'open', item: 2 });
  expect(rect(item(2))).toEqual(place);
  expect(shown(run({ action: 'list' }))).toHaveLength(3);
  expect(run({ action: 'shelve', items: [2], others: true }).counts).toMatchObject({ shelf: 2 });
  expect(shown(run({ action: 'list' })).map(({ number }) => number)).toEqual([2]);
});

test('a covered window comes to the front when the user asks for it', () => {
  const { run, open, item } = canvas();
  open();
  open();
  run({ action: 'move', item: 2, x: 0, y: 0 });
  run({ action: 'open', item: 1 });
  expect(item(1).covered_by).toBe(2);
  run({ action: 'open', item: 1 }, user);
  expect(item(1).covered_by).toBeUndefined();
  expect(item(1).selected).toBe(true);
  run({ action: 'raise', item: 2 }, user);
  expect(item(2).selected).toBe(true);
});

test('open places an item beside a neighbor', () => {
  const { open } = canvas();
  open();
  open();
  expect(rect(open(agent, { beside: 1 }))).toMatchObject({ x: 0, y: 30 });
});

test('open beside moves a window that already shows, but only into a free place', () => {
  const { run, open, item } = canvas();
  open();
  open();
  run({ action: 'move', item: 2, x: 0, y: 24 });
  run({ action: 'open', item: 2, beside: 1 });
  expect(rect(item(2))).toMatchObject({ x: 36, y: 0 });
});

test('deleting a text also removes what a canvas request key kept of it', () => {
  const { run, store, text, session } = canvas();
  const ref = text('Draft');
  const command = { action: 'open', ref, request_id: 'r1' } as const;
  run(command);
  store.deleteArtifact(store.artifacts.get(session().id, ref)!, 'user');
  expect(() => run(command)).toThrow('deleted content');
});

test('a closed item leaves for good and its number stays taken during the call', () => {
  const { run, open, store, session, wait, now } = canvas();
  open();
  open();
  store.voice.calls.start(session().id, 'call-1', now());
  const closed = run({ action: 'close', item: 1 });
  expect(closed.items).toMatchObject([{ number: 1, on_canvas: false }]);
  expect(closed.counts).toEqual({ canvas: 1, inbox: 0, shelf: 0 });
  expect(numbers(run({ action: 'list' }))).toEqual([2]);
  expect(() => run({ action: 'move', item: 1, x: 0 })).toThrow('no item 1');
  expect(open().number).toBe(3);
  store.voice.calls.finish(session().id, 'call-1', now());
  wait(1000);
  expect(open().number).toBe(1);
});

test('what a sender brings waits in the inbox until someone opens it', () => {
  const { run, store, text } = canvas();
  const ref = text('Plan');
  expect(store.workspace.canvas.receive('/project', agent, ref)).toBe(1);
  expect(store.workspace.canvas.receive('/project', agent, ref)).toBe(1);
  expect(run({ action: 'list' }).items).toMatchObject([{ number: 1, on_canvas: false }]);
  expect(run({ action: 'open', item: 1 }).items).toMatchObject([{ on_canvas: true }]);
});

test('fixed windows have a name and no number', () => {
  const { run } = canvas();
  run({ action: 'open', ref: 'inbox' });
  run({ action: 'open', ref: 'sessions' });
  const list = run({ action: 'list' });
  expect(list.items.map(({ name, title, number }) => [name, title, number])).toEqual([
    ['inbox', 'Inbox', undefined],
    ['sessions', 'Sessions', undefined],
  ]);
  run({ action: 'close', item: 'inbox' });
  expect(run({ action: 'list' }).items).toHaveLength(1);
});

test('decisions, series and sheets are named by what they ask or show', () => {
  const { run, db } = canvas();
  const time = '2027-01-01T00:00:00.000Z';
  db.query(
    `INSERT INTO decisions(id,folder,key,sender,state,revision,series_key,value,created_at,updated_at)
    VALUES('dec_1','/project','k','planner','open',1,'week',?,?,?)`,
  ).run(
    JSON.stringify({ content: { question: 'Which one?', series: { title: 'Weekly review' } } }),
    time,
    time,
  );
  db.query(`INSERT INTO documents VALUES('doc_1','/project','brief','1','current',1,?,?,?)`).run(
    JSON.stringify({ title: 'Morning brief', sender: 'chief' }),
    time,
    time,
  );
  for (const ref of ['dec_1', 'week', 'doc_1']) run({ action: 'open', ref });
  expect(
    run({ action: 'list' }).items.map(({ kind, title, sender }) => [kind, title, sender]),
  ).toEqual([
    ['decision', 'Which one?', 'planner'],
    ['series', 'Weekly review', 'planner'],
    ['document', 'Morning brief', 'chief'],
  ]);
});

test('an item whose content is gone keeps its reference as its name', () => {
  const { run, db, text } = canvas();
  const ref = text();
  run({ action: 'open', ref });
  db.query('DELETE FROM records WHERE id=?').run(ref);
  expect(run({ action: 'list' }).items).toMatchObject([{ title: ref, kind: 'artifact' }]);
});

test('a repeated request id never acts twice', () => {
  const { run, open, item } = canvas();
  open();
  const command = { action: 'resize', item: 1, scale: 0.5, request_id: 'r1' } as const;
  const first = run(command);
  expect(run(command)).toEqual(first);
  expect(rect(item(1))).toMatchObject({ w: 18, h: 15 });
  expect(() => run({ ...command, scale: 2 })).toThrow('reused');
  run(command, { principal: 'another', user: false });
  expect(rect(item(1))).toMatchObject({ w: 12, h: 8 });
});

test('with since, list holds only what others changed', () => {
  const { run, open } = canvas();
  open(user);
  const { seq } = run({ action: 'list' });
  run({ action: 'move', item: 1, x: 50 }, user);
  run({ action: 'move', item: 1, y: 10, sender: 'planner' });
  run({ action: 'raise', item: 1 }, user);
  const mine = run({ action: 'list', since: seq }, user);
  expect(mine.changes).toMatchObject([{ author: 'planner', action: 'move' }]);
  expect(mine.items.map(({ number }) => number)).toEqual([1]);
  expect(run({ action: 'list', since: mine.seq }, user).changes).toEqual([]);
});

test('a long list and a long history come in parts', () => {
  const { run, store, text } = canvas();
  for (let index = 0; index < 120; index++)
    store.workspace.canvas.receive('/project', agent, text());
  const first = run({ action: 'list' });
  expect([first.items.length, first.next]).toEqual([100, '100']);
  run({ action: 'close', item: 1 });
  // Paging goes on after the last number, also when an earlier item left.
  const rest = run({ action: 'list', after: first.next! });
  expect([rest.items.length, rest.next]).toEqual([20, undefined]);
  run({ action: 'open', item: 2 });
  for (let index = 0; index < 110; index++)
    run({ action: 'move', item: 2, x: (index + 1) % 2, sender: 'planner' });
  const changes = run({ action: 'list', since: 0 });
  expect(changes.changes).toHaveLength(100);
  const more = run({ action: 'list', since: 0, after: changes.next! });
  expect(more.changes).toHaveLength(10);
  expect(more.next).toBeUndefined();
});

test('a phone only lists, opens and closes, and leaves the desk as it is', () => {
  const { run, open, text, item } = canvas();
  const onDesk = open();
  run({ action: 'shelve', item: onDesk.number! });
  run({ action: 'open', item: 1, class: 'phone' });
  expect(desk(item(1)).shelved).toBe(true);
  const ref = text();
  run({ action: 'open', ref, class: 'phone' }, user);
  expect(run({ action: 'list', class: 'phone' }).counts).toEqual({
    canvas: 2,
    inbox: 0,
    shelf: 0,
  });
  // The desk gets no window from the phone: the item waits in its shelf.
  expect(desk(item(ref))).toMatchObject({ shelved: true });
  expect(desk(item(ref)).x).toBeUndefined();
  expect(() => run({ action: 'move', item: 1, x: 1, class: 'phone' })).toThrow('phone');
  run({ action: 'close', item: 1, class: 'phone' });
  expect(numbers(run({ action: 'list' }))).toEqual([2]);
});

test('a phone opens an item also when the desk is full', () => {
  const { run, open, text, item } = canvas();
  run({ action: 'resize', item: open().number!, w: 96, h: 54 });
  const ref = text();
  run({ action: 'open', ref, class: 'phone' });
  expect(item(ref).on_canvas).toBe(true);
});

test('what the user could not open does not become the selected window', () => {
  const { run, open, item, text } = canvas();
  run({ action: 'resize', item: open().number!, w: 96, h: 54 }, user);
  const ref = text();
  for (let attempt = 0; attempt < 2; attempt++) run({ action: 'open', ref }, user);
  expect(item(1).selected).toBe(true);
  expect(desk(item(1)).shelved).toBe(false);
  expect(item(ref).on_canvas).toBe(false);
});

test('a list with since shows what newly waits in the inbox', () => {
  const { run, store, text, open } = canvas();
  open(user);
  const { seq } = run({ action: 'list' });
  store.workspace.canvas.receive('/project', { principal: 'agent', name: 'planner' }, text('Plan'));
  run({ action: 'resize', item: 1, w: 96, h: 54 }, user);
  run({ action: 'open', ref: text('Report') });
  const news = run({ action: 'list', since: seq }, user);
  expect(news.changes?.map(({ author, action }) => [author, action])).toEqual([
    ['planner', 'receive'],
    ['agent', 'open'],
  ]);
  expect(news.items.map(({ title }) => title)).toEqual(['Plan', 'Report']);
});

test('a retry after the conversation of a text was deleted does not act again', () => {
  const { run, store, open, session, item } = canvas();
  open();
  const command = { action: 'resize', item: 1, scale: 0.5, request_id: 'r1' } as const;
  run(command);
  store.conversations.remove(session().id);
  expect(() => run(command)).toThrow('deleted content');
  expect(item(1).views[0]).toMatchObject({ w: 18 });
});

test('a command that names nothing usable changes nothing', () => {
  const { run, open, store, text, workspace } = canvas();
  open();
  store.workspace.canvas.receive('/project', agent, text());
  const before = run({ action: 'list' });
  const refused = [
    [{ action: 'open' }, 'needs item or ref'],
    [{ action: 'open', ref: 'art_unknown' }, 'nothing to open'],
    [{ action: 'open', ref: 'nothing' }, 'nothing to open'],
    [{ action: 'close' }, 'needs item'],
    [{ action: 'close', set: 'campaign' }, 'no set'],
    [{ action: 'move', x: 1 }, 'needs item'],
    [{ action: 'move', item: 2, x: 1 }, 'not on the canvas'],
    [{ action: 'shelve', item: 2 }, 'in the inbox'],
    [{ action: 'tidy' }, 'not available yet'],
  ] as const;
  for (const [command, reason] of refused) expect(() => run(command)).toThrow(reason);
  expect(run({ action: 'list' })).toEqual(before);
  expect(() => workspace('/elsewhere')({ action: 'close', item: 1 })).toThrow('no item');
  expect(workspace('/elsewhere')({ action: 'list' }).items).toEqual([]);
});

test('a named set stands for its items', () => {
  const { run, open, db } = canvas();
  open();
  open();
  open();
  db.query("UPDATE canvas_items SET set_name='campaign' WHERE number<3").run();
  expect(run({ action: 'list' }).items[0]).toMatchObject({ set: 'campaign' });
  expect(run({ action: 'shelve', set: 'campaign', others: true }).counts).toMatchObject({
    canvas: 2,
    shelf: 1,
  });
  expect(run({ action: 'close', set: 'campaign' }).counts).toMatchObject({ canvas: 0, shelf: 1 });
});

test('a change is announced to the folder and a look is not', () => {
  const { run, open, store } = canvas();
  const heard: string[] = [];
  store.workspace.subscribe((event) => heard.push(event.type));
  open();
  run({ action: 'list' });
  run({ action: 'raise', item: 1 }, user);
  expect(heard).toEqual(['canvas.changed']);
});
