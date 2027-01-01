import { expect, test } from 'bun:test';
import { canvasEvents, decisionEvents, initializeSchema } from '@ovh/core';
import type { Event, FolderEvent } from '@ovh/core/contracts';
import schema from '../../schemas/runtime.json';
import { connectEvents } from '../../apps/web/platform/events';
import { eventStream, readEvents } from '../../packages/server/src/ingress/events';
import { migrations } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { clock, database, harness } from './helpers';

/** A database as the release before left it, with three events of one conversation. */
function before() {
  const db = database();
  initializeVersionedSchema(db, migrations.slice(0, 1));
  db.exec(`INSERT INTO sessions VALUES('ses_1','/project','{}');
    INSERT INTO events(session_id,time,value) VALUES('ses_1','2026-12-01T00:00:00.000Z','{"type":"one"}');
    INSERT INTO events(session_id,time,value) VALUES('ses_1','2026-12-02T00:00:00.000Z','{"type":"two"}');
    INSERT INTO events(session_id,time,value) VALUES('ses_1','2026-12-03T00:00:00.000Z','{"type":"three"}');
    UPDATE retention SET floor=1;`);
  return db;
}
const rows = (db: ReturnType<typeof database>) =>
  db.query('SELECT seq,session_id,folder,time,value FROM events ORDER BY seq').all();
const counter = (db: ReturnType<typeof database>) =>
  db.query("SELECT name,seq FROM sqlite_sequence WHERE name LIKE 'events%'").all();

test.each([
  ['all events kept', '', 3],
  ['the newest events deleted', 'DELETE FROM events WHERE seq>1;', 1],
  ['every event deleted', 'DELETE FROM events;', 0],
])('the upgrade keeps the event counter and the retention floor: %s', (_, removal, kept) => {
  const db = before();
  if (removal) db.exec(removal);
  const old = db.query('SELECT seq,session_id,time,value FROM events ORDER BY seq').all();
  initializeSchema(db);
  expect(rows(db)).toEqual(old.map((row) => ({ ...(row as object), folder: null })));
  expect(old).toHaveLength(kept);
  expect(counter(db)).toEqual([{ name: 'events', seq: 3 }]);
  expect(db.query('SELECT floor FROM retention').get()).toEqual({ floor: 1 });
  db.query('INSERT INTO events(folder,time,value) VALUES(?,?,?)').run(
    '/project',
    clock.now(),
    '{}',
  );
  expect(db.query('SELECT max(seq) AS seq FROM events').get()).toEqual({ seq: 4 });
  db.close();
});

test('a cursor from before the upgrade reads on, also when every event is gone', () => {
  const db = before();
  db.exec('DELETE FROM events');
  const { store } = harness(db);
  expect(() => store.validateCursor(3)).not.toThrow();
  expect(store.workspace.feed(3)).toEqual([]);
  store.workspace.announce('/project', 'canvas.changed', [], {});
  expect(store.workspace.feed(3).map(({ seq }) => seq)).toEqual([4]);
  store.close();
});

test('a database that never logged an event starts its counter at one', () => {
  const db = database();
  initializeSchema(db);
  db.query('INSERT INTO events(folder,time,value) VALUES(?,?,?)').run(
    '/project',
    clock.now(),
    '{}',
  );
  expect(counter(db)).toEqual([{ name: 'events', seq: 1 }]);
  db.close();
});

test('an event belongs to a conversation or to a folder, never to both or neither', () => {
  const db = database();
  initializeSchema(db);
  db.exec("INSERT INTO sessions VALUES('ses_1','/project','{}')");
  const insert = db.query('INSERT INTO events(session_id,folder,time,value) VALUES(?,?,?,?)');
  expect(() => insert.run('ses_1', '/project', clock.now(), '{}')).toThrow('CHECK');
  expect(() => insert.run(null, null, clock.now(), '{}')).toThrow('CHECK');
  db.close();
});

test('a released canvas item frees its number and reference', () => {
  const db = database();
  initializeSchema(db);
  const add = db.query(
    'INSERT INTO canvas_items(id,folder,ref,number,used_at,released_at) VALUES(?,?,?,?,?,?)',
  );
  add.run('itm_1', '/project', 'art_1', 1, clock.now(), null);
  expect(() => add.run('itm_2', '/project', 'art_2', 1, clock.now(), null)).toThrow('UNIQUE');
  expect(() => add.run('itm_2', '/project', 'art_1', 2, clock.now(), null)).toThrow('UNIQUE');
  add.run('itm_2', '/other', 'art_1', 1, clock.now(), null);
  db.exec(`UPDATE canvas_items SET released_at='${clock.now()}' WHERE id='itm_1'`);
  add.run('itm_3', '/project', 'art_1', 1, clock.now(), null);
  db.close();
});

test('the domains announce every folder event that the contract knows', () => {
  expect<string[]>([...decisionEvents, ...canvasEvents].sort()).toEqual(
    [...schema.$defs.FolderEvent.properties.type.enum].sort(),
  );
});

test('the feed orders folder and conversation events, and other readers never see the former', () => {
  const { store } = harness();
  const here = store.create('/project');
  const heard: string[] = [];
  const folder: string[] = [];
  store.subscribe((event) => heard.push(event.type));
  const unsubscribe = store.workspace.subscribe((event) => folder.push(event.type));
  const start = store.watermark();
  const first = store.workspace.announce('/project', 'decision.changed', ['dec_1'], {
    id: 'dec_1',
  });
  store.recordEvent(here.id, 'server.started', {});
  store.workspace.announce('/other', 'canvas.changed', [], { seq: 1 });
  expect(first).toMatchObject({ seq: start + 1, folder: '/project', source: 'runtime' });
  expect(heard).toEqual(['server.started']);
  expect(folder).toEqual(['decision.changed', 'canvas.changed']);
  expect(store.events(start).map(({ type }) => type)).toEqual(['server.started']);
  const own = { folder: '/project', folderEvents: true };
  expect(store.workspace.feed(start, 10, here.id, own).map(({ type }) => type)).toEqual([
    'decision.changed',
    'server.started',
  ]);
  expect(store.workspace.feed(start, 10, here.id, { folder: '/project' })).toHaveLength(1);
  expect(store.workspace.feed(start)).toHaveLength(3);
  expect(store.replayExceeds(start, 1, here.id, own)).toBe(true);
  expect(store.replayExceeds(start, 2, here.id, own)).toBe(false);
  unsubscribe();
  store.workspace.announce('/project', 'senders.changed', [], {});
  expect(folder).toHaveLength(2);
  store.close();
});

test('removing a conversation leaves the events of its folder', () => {
  const { store } = harness();
  const old = store.create('/project');
  store.create('/project');
  const start = store.watermark();
  store.workspace.announce('/project', 'decision.changed', [], {});
  store.conversations.remove(old.id);
  expect(store.workspace.feed(start).map(({ type }) => type)).toContain('decision.changed');
  store.close();
});

test('old folder events are pruned like the others and move the floor', () => {
  let now = '2026-10-01T00:00:00.000Z';
  const { store } = harness(database(), { now: () => now });
  const { seq } = store.workspace.announce('/project', 'canvas.changed', [], {});
  now = clock.now();
  store.prune();
  expect(store.workspace.feed(seq)).toEqual([]);
  expect(() => store.workspace.feed(seq - 1)).toThrow('expired');
  store.close();
});

async function frames(response: Response, count: number) {
  const reader = response.body!.getReader();
  const read: (Event | FolderEvent)[] = [];
  const decoder = new TextDecoder();
  while (read.length < count) {
    const data = decoder
      .decode((await reader.read()).value)
      .split('\n')
      .find((line) => line.startsWith('data: '));
    if (data) read.push(JSON.parse(data.slice(6)) as Event | FolderEvent);
  }
  await reader.cancel();
  return read.map(({ type }) => type);
}

const config = { values: { profile: {} } } as unknown as Parameters<typeof readEvents>[2]['config'];

test.each([
  [
    'signed-in user',
    { kind: 'operator', sender: 'user', valid: () => true, watch: () => () => {} },
  ],
  ['user of an open loopback server', { kind: 'local', sender: 'local' }],
] as const)(
  'the stream of the %s mixes both kinds and wakes for a folder event',
  async (_, who) => {
    const { store } = harness();
    const session = store.create('/project');
    const start = store.watermark();
    const request = new Request(`http://local/v1/events?after=${start}`);
    const response = readEvents(
      request,
      new URL(request.url),
      { store, sessionId: session.id, config, conversations: {}, canvas: { enabled: () => true } },
      who,
      () => session.id,
    );
    const read = frames(response, 3);
    await Bun.sleep(5);
    store.workspace.announce('/project', 'decision.changed', [], {});
    store.recordEvent(session.id, 'server.started', {});
    store.workspace.announce('/other', 'senders.changed', [], {});
    store.workspace.announce('/project', 'canvas.present', [], {});
    expect(await read).toEqual(['decision.changed', 'server.started', 'canvas.present']);
    store.close();
  },
);

test('the stream sends folder events only while the canvas preview is on', async () => {
  const { store } = harness();
  const session = store.create('/project');
  const start = store.watermark();
  let on = false;
  const request = new Request(`http://local/v1/events?after=${start}`);
  const response = readEvents(
    request,
    new URL(request.url),
    { store, sessionId: session.id, config, canvas: { enabled: () => on } },
    { kind: 'local', sender: 'local' },
    () => session.id,
  );
  const reader = response.body!.getReader();
  await reader.read();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  store.workspace.announce('/project', 'decision.changed', [], {});
  store.recordEvent(session.id, 'server.started', {});
  expect(await next()).toContain('event: server.started');
  on = true;
  store.workspace.announce('/project', 'canvas.changed', [], {});
  expect(await next()).toContain('event: canvas.changed');
  await reader.cancel();
  store.close();
});

test('a stream without the folder scope skips folder events', async () => {
  const { store } = harness();
  const session = store.create('/project');
  const start = store.watermark();
  store.workspace.announce('/project', 'decision.changed', [], {});
  store.recordEvent(session.id, 'server.started', {});
  const response = eventStream(store, start, new AbortController().signal, {
    sessionId: session.id,
    scope: { folder: '/project' },
  });
  expect(await frames(response, 1)).toEqual(['server.started']);
  store.close();
});

test('the browser passes folder events on although they name no conversation', async () => {
  const { store } = harness();
  const session = store.create('/project');
  const start = store.watermark();
  for (const type of [...decisionEvents, ...canvasEvents])
    store.workspace.announce('/project', type, [], {});
  const sent = store.workspace
    .feed(start)
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join('');
  const seen: string[] = [];
  const done = Promise.withResolvers<void>();
  const snapshot = store.snapshot(session.id);
  const close = connectEvents(
    {
      snapshot: () => {},
      event: ({ type }) => {
        seen.push(type);
        if (seen.length === 4) done.resolve();
      },
      reload: () => {},
    },
    {
      fetch: ((path: string) =>
        Promise.resolve(
          path === '/v1/session'
            ? Response.json({ ...snapshot, watermark: start })
            : new Response(sent),
        )) as unknown as typeof fetch,
      after: () => () => {},
    },
  );
  await done.promise;
  close();
  expect(seen).toEqual([...decisionEvents, ...canvasEvents]);
  store.close();
});
