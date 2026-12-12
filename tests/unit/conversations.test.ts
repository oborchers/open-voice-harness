import { expect, test } from 'bun:test';
import { conversationId, migrate, migrations, Store, messageScope } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  ConversationPage,
  ConversationSelection,
  ConversationView,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { api } from '../../packages/server/src/ingress/api';
import { Tokens, effectiveConfig } from '@ovh/core';
import { database, harness, clock } from './helpers';

function fixture(live?: RuntimeConfig['profile']['live']) {
  const h = harness();
  const first = h.store.resume('/project');
  const config = effectiveConfig([], false);
  if (live) config.values.profile.live = live;
  const route = api({
    store: h.store,
    tokens: new Tokens(h.db, { hash: (s) => s }),
    config,
    sessionId: first.id,
    origins: new Set(['http://localhost']),
    openapi: {},
  });
  const request = (path = '', method = 'GET', key = 'key') =>
    route(
      new Request('http://localhost/v1/conversations' + path, {
        method,
        headers: { Host: 'localhost', 'Idempotency-Key': key },
      }),
    );
  return { ...h, first, request, config };
}

test('conversation pages are stable, folder-scoped and preserve transcript beyond summary and retention', async () => {
  const f = fixture();
  const id = conversationId(f.first.id);
  expect(f.store.conversations.get('/project', id).title).toBe('New conversation');
  f.store.transcript(f.first.id, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    text: 'Use PostgreSQL.\nKeep this decision.',
  });
  f.store.transcript(f.first.id, {
    role: 'assistant',
    origin: 'voice',
    hearing: 'uncertain',
    text: 'Agreed.',
  });
  f.store.transcript(f.first.id, {
    role: 'user',
    origin: 'typed',
    hearing: 'received',
    text: 'Typed follow-up',
    attachments: [{ kind: 'image', reference: 'asset:test', name: 'test', mediaType: 'image/png' }],
  });
  f.store.transcript(f.first.id, {
    role: 'assistant',
    origin: 'typed',
    hearing: 'uncertain',
    text: '',
    attachments: [{ kind: 'file', reference: 'asset:file' }],
  });
  f.store.transcript(f.first.id, { role: 'user', origin: 'voice', hearing: 'received', text: '' });
  const through = f.store.conversation.pending(f.first.id).at(-1)!.sequence;
  f.store.conversation.save(f.first.id, through, {
    conversation: 'Decision',
    important: 'Use PostgreSQL.',
  });
  f.db.query('DELETE FROM events').run();
  const second = (await (await f.request('', 'POST', 'create2')).json()) as ConversationSelection;
  f.store.create('/foreign');
  const firstPage = (await (await f.request('?limit=1')).json()) as ConversationPage;
  expect(firstPage.conversations.map((c) => c.id)).toEqual([second.conversation.id]);
  expect(firstPage.selectedId).toBe(second.conversation.id);
  const last = (await (
    await f.request(`?limit=1&cursor=${firstPage.nextCursor}`)
  ).json()) as ConversationPage;
  expect(last.conversations[0]!.title).toBe('Use PostgreSQL. Keep this decision.');
  expect(last.nextCursor).toBeUndefined();
  const page = (await (await f.request(`/${id}?limit=2`)).json()) as ConversationView;
  expect(page.entries.map((e) => e.hearing)).toEqual(['received', 'uncertain']);
  const tail = (await (
    await f.request(`/${id}?limit=2&cursor=${page.nextCursor}`)
  ).json()) as ConversationView;
  expect(tail.entries.map((e) => e.origin)).toEqual(['typed', 'typed']);
  expect(tail.entries[0]!.attachments![0]!.reference).toBe('asset:test');
  expect(tail.nextCursor).toBeUndefined();
  expect(f.store.conversation.pending(f.first.id)).toEqual([]);
  expect(f.store.conversations.page('/project', id, 100).entries).toHaveLength(4);
  for (const path of [
    '?limit=0',
    '?limit=101',
    '?limit=a',
    '?cursor=-1',
    '?cursor=9007199254740992',
  ])
    expect((await f.request(path)).status).toBe(400);
  expect((await f.request('/bad')).status).toBe(400);
  expect((await f.request('/' + conversationId(f.store.resume('/foreign').id))).status).toBe(404);
  expect((await f.request(`/${id}/bad`)).status).toBe(404);
  expect((await f.request(`/${id}/resume/extra`)).status).toBe(404);
  expect((await f.request(`/${id}`, 'PATCH')).status).toBe(404);
  expect((await f.request('', 'POST', '')).status).toBe(400);
  f.store.close();
});

test('selection, idempotency, task results and deletion leave no restorable conversation content', async () => {
  const f = fixture();
  const id = conversationId(f.first.id);
  const created = (await (await f.request('', 'POST', 'new')).json()) as ConversationSelection;
  expect(await (await f.request('', 'POST', 'new')).json()).toEqual(created);
  expect(created.audio.hello).toEqual({ type: 'hello', version: 1, newStart: true });
  expect((await f.request(`/${id}/resume`, 'POST', 'resume')).status).toBe(200);
  expect(f.store.resume('/project').id).toBe(f.first.id);
  const taskId = parseId('task', 'task_' + '1'.repeat(26));
  const task = { id: taskId, sessionId: f.first.id, state: 'running' as const, data: {} };
  f.store.putRecord(task);
  const conflict = await f.request(`/${id}`, 'DELETE', 'delete');
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ tasks: [{ id: taskId }] });
  f.store.putRecord({
    ...task,
    state: 'completed',
    data: { output: 'The result stays with this conversation.' },
  });
  f.store.putRecord({
    ...task,
    state: 'completed',
    data: { output: 'The result stays with this conversation.' },
  });
  expect(f.store.conversations.history(f.first.id)).toHaveLength(1);
  f.store.transcript(f.first.id, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    text: 'private decision',
  });
  const end = f.store.conversation.pending(f.first.id).at(-1)!.sequence;
  f.store.conversation.save(f.first.id, end, { conversation: 'private summary', important: '' });
  f.store.mutate(`legacy:${f.first.id}`, 'cached', '', () => f.store.snapshot(f.first.id));
  expect((await f.request(`/${id}`, 'DELETE', 'delete')).status).toBe(200);
  expect((await f.request(`/${id}`)).status).toBe(404);
  expect((await f.request(`/${id}/resume`, 'POST', 'resume')).status).toBe(404);
  expect((await f.request(`/${id}`, 'DELETE', 'delete')).status).toBe(200);
  for (const table of [
    'transcript',
    'voice_state',
    'conversation_memory',
    'conversation_entries',
    'records',
    'events',
    'conversations',
  ])
    expect(
      f.db.query(`SELECT count(*) AS count FROM ${table} WHERE session_id=?`).get(f.first.id),
    ).toEqual({ count: 0 });
  expect(f.store.conversation.read(f.first.id)).toEqual({ through: 0 });
  expect(f.store.voice.history(f.first.id)).toEqual([]);
  expect(
    f.db
      .query(
        "SELECT count(*) AS count FROM idempotency WHERE instr(result,'private')>0 OR instr(scope,?)>0",
      )
      .get(f.first.id),
  ).toEqual({ count: 0 });
  expect((await f.request('/' + created.conversation.id, 'DELETE', 'inactive')).status).toBe(200);
  f.store.close();
});

test('additive migration retains prior history, summary and available transcript with honest hearing states', () => {
  const db = database();
  // This fixture predates the conversation migration (version 6), regardless of later additions.
  migrations.slice(0, 5).forEach((sql) => db.exec(sql));
  db.exec('PRAGMA user_version=5');
  const one = parseId('ses', 'ses_' + '1'.repeat(26));
  const two = parseId('ses', 'ses_' + '2'.repeat(26));
  for (const id of [one, two]) {
    db.query('INSERT INTO sessions VALUES(?,?,?)').run(
      id,
      '/project',
      JSON.stringify({
        id,
        folder: '/project',
        state: 'detached',
        clientGen: 0,
        providerGen: 0,
        backendGen: 0,
        playbackEpoch: 0,
      }),
    );
    db.query('INSERT INTO voice_state VALUES(?,?)').run(
      id,
      JSON.stringify({ history: [{ role: 'user', text: 'retained history' }] }),
    );
    db.query('INSERT INTO conversation_memory VALUES(?,?)').run(
      id,
      JSON.stringify({
        through: 0,
        summary: { conversation: 'Old summary', important: 'Old decision' },
        asOf: clock.now(),
      }),
    );
  }
  db.query('INSERT INTO events(session_id,time,value) VALUES(?,?,?)').run(
    one,
    clock.now(),
    JSON.stringify({
      type: 'live.transcript',
      data: { role: 'assistant', text: 'Not confirmed heard' },
    }),
  );
  const cached = 'msg_' + '1'.repeat(26);
  db.query('INSERT INTO idempotency VALUES(?,?,?,?)').run(
    `${one}:notify:legacy:principal`,
    'retry',
    'fingerprint',
    JSON.stringify(cached),
  );
  migrate(db);
  migrate(db);
  const store = new Store(db, clock, {
    next: () => {
      throw new Error('No new session expected');
    },
  });
  expect(store.resume('/project').id).toBe(two);
  expect(store.approvals.get('/project')).toBe('ask');
  expect(
    store.idempotentResult(messageScope('/project', 'notify', 'legacy:principal'), 'retry'),
  ).toBe(cached);
  expect(store.conversations.history(one)).toMatchObject([
    { role: 'assistant', hearing: 'uncertain' },
  ]);
  expect(store.conversations.history(two)).toMatchObject([
    { role: 'user', hearing: 'received', text: 'retained history' },
  ]);
  expect(store.conversation.read(one).summary!.important).toBe('Old decision');
  store.conversations.select('/project', one);
  expect(store.resume('/project').id).toBe(one);
  expect(() =>
    store.transcript(one, {
      role: 'user',
      text: 'x',
      origin: 'invalid',
      hearing: 'heard',
    } as never),
  ).toThrow('Invalid transcript');
  store.close();
});

test('voice selection includes the transport-specific initial handshake', async () => {
  const f = fixture({ adapter: 'gpt-live' });
  const rtc = (await (await f.request('', 'POST', 'rtc')).json()) as ConversationSelection;
  expect(rtc.audio.transport).toBe('webrtc');
  expect(rtc.audio.hello.capabilities).toEqual(['rtc']);
  const other = fixture({ adapter: 'gpt-live', transport: 'websocket' });
  const pcm = (await (await other.request('', 'POST', 'pcm')).json()) as ConversationSelection;
  expect(pcm.audio.transport).toBe('websocket');
  f.store.close();
  other.store.close();
});

test('automatic titles join the opening user transcript deltas without a model call', () => {
  const f = fixture();
  for (const text of ['We ', 'choose ', 'PostgreSQL.'])
    f.store.transcript(f.first.id, { role: 'user', text, origin: 'voice', hearing: 'received' });
  f.store.transcript(f.first.id, {
    role: 'assistant',
    text: 'Agreed.',
    origin: 'voice',
    hearing: 'uncertain',
  });
  f.store.transcript(f.first.id, {
    role: 'user',
    text: 'A later topic',
    origin: 'typed',
    hearing: 'received',
  });
  expect(f.store.conversations.get('/project', conversationId(f.first.id)).title).toBe(
    'We choose PostgreSQL.',
  );
  f.store.close();
});

test('open backend requests keep their task principal bound after a task completes', () => {
  const f = fixture();
  const taskId = parseId('task', 'task_' + '2'.repeat(26));
  const requestId = parseId('req', 'req_' + '3'.repeat(26));
  f.store.putRecord({
    id: taskId,
    sessionId: f.first.id,
    state: 'completed',
    data: { principal: 'worker', output: '' },
  });
  expect(f.store.conversations.taskOwners('/project', 'worker')).toEqual([]);
  f.store.putRecord({
    id: requestId,
    sessionId: f.first.id,
    kind: 'input',
    state: 'open',
    data: {
      input: {
        requestId,
        taskId,
        kind: 'input',
        source: 'worker',
        correlationId: 'question',
        question: 'Which branch?',
        options: [],
        details: {},
      },
      answer: null,
      forward_failed: false,
    },
  });
  expect(f.store.conversations.taskOwners('/project', 'worker')).toEqual([f.first.id]);
  expect(f.store.conversations.taskOwners('/project', 'other')).toEqual([]);
  const request = f.store.record(requestId)! as import('@ovh/core/contracts').Request;
  f.store.putRecord({ ...request, state: 'resolved' });
  expect(f.store.conversations.taskOwners('/project', 'worker')).toEqual([]);
  f.store.close();
});
