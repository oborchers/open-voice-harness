import { expect, test } from 'bun:test';
import { conversationId, messageScope } from '@ovh/core';
const fakeConfig = () =>
  effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
import { parseId, voiceBlocks } from '@ovh/core/contracts';
import type {
  ConversationPage,
  ConversationSelection,
  ConversationView,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { api } from '../../packages/server/src/ingress/api';
import { Tokens, effectiveConfig } from '@ovh/core';
import { resolvedLive } from '../live/configured-adapter';
import { harness, clock, database } from './helpers';
import { migrations } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';

function fixture(live?: RuntimeConfig['profile']['live']) {
  const h = harness();
  const first = h.store.resume('/project');
  const config = fakeConfig();
  if (live)
    Object.assign(config.values.profile, {
      live: {
        ...live,
        adapters: {
          'gpt-live': { responsesModel: 'fixture-dispatcher', ...live.adapters?.['gpt-live'] },
        },
      },
      prompt: 'Fixture voice prompt',
    });
  const route = api({
    resolveLive: () => resolvedLive(config.values.profile),
    store: h.store,
    tokens: new Tokens(h.db, { hash: (s) => s }, h.ids),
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

test('transcript proof uses sequence order when model and user entries share a timestamp', () => {
  const {
    store,
    first: { id },
  } = fixture();
  try {
    const user = { role: 'user', origin: 'voice', hearing: 'received' } as const;
    store.transcript(id, { ...user, text: 'Previous call.' });
    store.claimVoice(id, 0, { token: 'resume', newStart: true }, { hash: (text) => text });
    const start = store.voice.transcriptStart(id)!;
    expect(store.conversations.userTranscript(id, { start })).toMatchObject({
      sinceSequence: null,
      entries: [],
      none: true,
    });

    store.transcript(id, { ...user, text: 'Old request.' });
    const model = store.transcript(id, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'played',
      text: 'What next?',
    })!;
    const input = store.transcript(id, { ...user, text: 'New request.' })!;
    expect(input.time).toBe(model.time);
    expect(store.conversations.userTranscript(id, { start })).toEqual({
      sessionId: id,
      since: model.time,
      sinceSequence: model.sequence,
      requestedAt: model.time,
      entries: [
        {
          id: String(input.sequence),
          sequence: input.sequence,
          time: input.time,
          text: input.text,
        },
      ],
      none: false,
    });
  } finally {
    store.close();
  }
});

test.each(['long entry', 'many entries'])(
  'transcript proof stores only references for %s',
  (mode) => {
    const {
      store,
      first: { id },
    } = fixture();
    try {
      const texts = mode === 'long entry' ? ['ä'.repeat(2049)] : Array<string>(65).fill('Go on.');
      const rows = texts.map((text) =>
        store.transcript(id, {
          role: 'user',
          origin: 'typed',
          hearing: 'received',
          text,
        })!,
      );
      const proof = store.conversations.userTranscript(id, { typedOnly: true });
      expect(proof).toMatchObject({ none: false, overflow: true, entries: [] });
      expect([...(proof.references ?? [])]).toEqual(
        rows.map(({ sequence }) => ({ sequence, id: String(sequence) })),
      );
      const { entries } = store.conversations.verifyTranscript(
        '/project',
        id,
        rows.slice(0, 64).map(({ sequence }) => sequence),
      );
      expect(entries.map(({ text }) => text)).toEqual(texts.slice(0, 64));
    } finally {
      store.close();
    }
  },
);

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
  expect((await f.request(`/${id}`, 'PATCH')).status).toBe(400);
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
  const task = {
    id: taskId,
    sessionId: f.first.id,
    conversationId: id,
    state: 'running' as const,
    data: { agent: 'worker', title: 'Produce result' },
  };
  f.store.putRecord(task);
  const conflict = await f.request(`/${id}`, 'DELETE', 'delete');
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ tasks: [{ id: taskId }] });
  f.store.putRecord({
    ...task,
    state: 'completed',
    data: {
      ...task.data,
      finishedAt: clock.now(),
      output: 'The result stays with this conversation.',
    },
  });
  f.store.putRecord({
    ...task,
    state: 'completed',
    data: {
      ...task.data,
      finishedAt: clock.now(),
      output: 'The result stays with this conversation.',
    },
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
  const messageId = parseId('msg', 'msg_' + '1'.repeat(26));
  const scope = messageScope('/project', 'notify', 'worker');
  const jobs = JSON.stringify(['/project', 'agent-job', 'worker']);
  f.store.putRecord({ id: messageId, sessionId: f.first.id, state: 'heard', data: {} });
  f.store.mutate(scope, 'notification', '{"text":"private notice"}', () => messageId);
  f.store.mutate(jobs, 'job', '{"prompt":"private prompt"}', () => ({ taskId }));
  f.store.mutate(`agent:${f.first.id}`, 'accepted', '', () => ({ taskId }));
  f.store.mutate(`principal:agent-event:${f.first.id}`, 'event', '', () => ({ accepted: true }));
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
  expect(f.store.conversations.history(f.first.id)).toEqual([]);
  expect(() => f.store.idempotentResult(scope, 'notification')).toThrow(
    'Idempotency key belongs to a deleted conversation',
  );
  expect(() => f.store.mutate(scope, 'notification', 'changed', () => 'new')).toThrow(
    'Idempotency key belongs to a deleted conversation',
  );
  expect(
    f.db.query('SELECT fingerprint,result FROM idempotency WHERE scope IN (?,?)').all(scope, jobs),
  ).toEqual([
    { fingerprint: '', result: '' },
    { fingerprint: '', result: '' },
  ]);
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

test('voice selection includes the transport-specific initial handshake', async () => {
  const f = fixture({ adapter: 'gpt-live' });
  const rtc = (await (await f.request('', 'POST', 'rtc')).json()) as ConversationSelection;
  expect(rtc.audio.transport).toBe('webrtc');
  expect(rtc.audio.hello.capabilities).toEqual(['rtc']);
  const other = fixture({
    adapter: 'gpt-live',
    adapters: { 'gpt-live': { transport: 'websocket' } },
  });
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

test('conversation history and sidebar use the whole opening contribution after overlapping speech', () => {
  const f = fixture();
  const user = { role: 'user', origin: 'voice', hearing: 'received' } as const;
  f.store.transcript(f.first.id, { ...user, text: 'Hi, grü' });
  f.store.transcript(f.first.id, {
    role: 'assistant',
    origin: 'voice',
    hearing: 'uncertain',
    text: 'Hello.',
  });
  f.store.transcript(f.first.id, { ...user, text: 'ß dich.' });
  f.store.transcript(f.first.id, { ...user, inputId: 'next', text: 'A separate turn.' });
  f.db
    .query("UPDATE conversations SET title='Hi, grü',title_open=0 WHERE session_id=?")
    .run(f.first.id);
  const id = conversationId(f.first.id);
  expect(f.store.conversations.page('/project', id, 1).conversation.title).toBe('Hi, grüß dich.');
  expect(f.store.conversations.list('/project', 1).conversations[0]?.title).toBe('Hi, grüß dich.');
  f.store.close();
});

test('open backend requests keep their task principal bound after a task completes', () => {
  const f = fixture();
  const taskId = parseId('task', 'task_' + '2'.repeat(26));
  const requestId = parseId('req', 'req_' + '3'.repeat(26));
  f.store.putRecord({
    id: taskId,
    sessionId: f.first.id,
    conversationId: f.first.conversationId,
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Answer request',
      finishedAt: clock.now(),
      principal: 'worker',
      output: '',
    },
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

test('a legacy automatically cached title does not become a manual name on upgrade', () => {
  const db = database();
  try {
    initializeVersionedSchema(
      db,
      migrations.filter(({ version }) => version <= 5),
    );
    const id = parseId('ses', 'ses_00000000000000000000000001');
    db.query('INSERT INTO sessions VALUES (?,?,?)').run(id, '/project', '{}');
    db.query(
      'INSERT INTO conversations(session_id,title,title_open,created_at,activity_at) VALUES (?,?,?,?,?)',
    ).run(id, 'Legacy cached title', 0, clock.now(), clock.now());
    db.query('INSERT INTO transcript(session_id,value,model_value) VALUES (?,?,?)').run(
      id,
      JSON.stringify({ role: 'user', origin: 'typed', text: 'Saved opening sentence' }),
      '{}',
    );
    const { store } = harness(db);
    const conversation = store.conversations.get('/project', conversationId(id));
    expect(conversation.title).toBe('Saved opening sentence');
    expect(conversation.titleSource).toBeUndefined();
    expect(store.conversations.titles.claim(id)).toBe(true);
    expect(store.conversations.titles.claim(id)).toBe(false);
  } finally {
    db.close();
  }
});

test('title input uses transcript neighbors within the conversation despite global gaps', () => {
  let time = Date.parse(clock.now());
  const { store } = harness(undefined, { now: () => new Date(time).toISOString() });
  try {
    const a = store.create('/project').id;
    const b = store.create('/project').id;
    const user = { role: 'user', origin: 'voice', providerGen: 1, hearing: 'received' } as const;
    const assistant = {
      role: 'assistant',
      origin: 'voice',
      providerGen: 1,
      hearing: 'uncertain',
    } as const;
    const first = store.transcript(a, { ...user, text: 'Die Druckerei sucht neues Papier. ' })!;
    time += 1000;
    store.transcript(b, {
      role: 'user',
      origin: 'typed',
      text: 'Anderes Gespräch.',
      hearing: 'received',
    });
    time += 1000;
    const second = store.transcript(a, { ...user, text: 'Was empfiehlst du?' })!;
    const answer = store.transcript(a, { ...assistant, text: 'Ich empfehle Recyclingpapier.' })!;
    expect(second.sequence - first.sequence).toBe(2);

    const view = voiceBlocks(store.conversations.history(a)).get(first.sequence)!;
    const visible = view.map(({ text }) => text).join('');
    expect(visible).toBe('Die Druckerei sucht neues Papier. Was empfiehlst du?');
    expect(store.conversations.titles.question(a, answer)).toBe(visible);

    const next = store.transcript(a, { ...user, text: 'Wie lange ist ' })!;
    store.transcript(a, {
      role: 'agent',
      origin: 'agent',
      text: 'Found the hours',
      hearing: 'received',
    });
    store.transcript(a, {
      ...assistant,
      text: '',
      toolEvent: { kind: 'tool_result', tool: 'read', state: 'running' },
    });
    const last = store.transcript(a, { ...user, text: 'das Museum geöffnet?' })!;
    const secondAnswer = store.transcript(a, { ...assistant, text: 'Bis achtzehn Uhr.' })!;
    expect(store.conversations.titles.question(a, secondAnswer)).toBe(next.text + last.text);

    const afterReconnect = store.transcript(a, { ...assistant, providerGen: 2, text: 'Ready.' })!;
    expect(store.conversations.titles.question(a, afterReconnect)).toBe('');
    store.transcript(a, {
      role: 'user',
      origin: 'typed',
      text: 'This is a typed turn.',
      hearing: 'received',
    });
    const unsolicited = store.transcript(a, {
      ...assistant,
      providerGen: 2,
      text: 'Ready again.',
    })!;
    expect(store.conversations.titles.question(a, unsolicited)).toBe('');
  } finally {
    store.close();
  }
});

test('the selected event stream includes other titles from the same folder only', () => {
  const { store } = harness();
  try {
    const active = store.create('/project').id;
    const other = store.create('/project').id;
    const foreign = store.create('/elsewhere').id;
    const watermark = store.watermark();
    store.recordEvent(other, 'conversation.title', { title: 'Paper order' });
    store.recordEvent(other, 'conversation.transcript', { text: 'Other transcript' });
    store.recordEvent(foreign, 'conversation.title', { title: 'Other folder' });
    const scope = { folder: '/project', conversationTitles: true };
    const seen = store.events(watermark, 10, active, scope);
    expect(seen).toMatchObject([{ type: 'conversation.title', sessionId: other }]);
    expect(store.events(watermark, 10, active)).toEqual([]);
    store.recordEvent(other, 'record.changed', {
      id: 'task_fixture',
      data: { requester: 'worker' },
    });
    const owned = store.events(watermark, 10, undefined, {
      folder: '/project',
      own: { owner: 'worker', principal: 'worker' },
    });
    expect(owned).toMatchObject([{ type: 'record.changed', sessionId: other }]);
  } finally {
    store.close();
  }
});

test('title input uses audio order when an earlier fragment arrives last', () => {
  const { store } = harness();
  try {
    const a = store.create('/project').id;
    const b = store.create('/project').id;
    const user = { role: 'user', origin: 'voice', providerGen: 1, hearing: 'received' } as const;
    const voice = (text: string, startMs: number, endMs: number) =>
      store.transcript(a, { ...user, text, providerTiming: { startMs, endMs } })!;
    voice('Wie lange ist das Museum geöffnet?', 0, 1000);
    store.transcript(a, {
      role: 'assistant',
      origin: 'voice',
      providerGen: 1,
      text: 'Bis achtzehn Uhr.',
      hearing: 'uncertain',
    });
    const first = voice('Die Druckerei sucht neues Papier. ', 8100, 9500);
    store.transcript(b, {
      role: 'user',
      origin: 'typed',
      text: 'Anderes Gespräch.',
      hearing: 'received',
    });
    voice('Was empfiehlst du?', 11400, 12100);
    voice('Es soll matt sein. ', 9650, 11300);
    // A late caption from the earlier topic must not become the anchor of the current exchange.
    voice('Hat es sonntags offen?', 1200, 2400);
    const answer = store.transcript(a, {
      role: 'assistant',
      origin: 'voice',
      providerGen: 1,
      text: 'Ich empfehle Recyclingpapier.',
      hearing: 'uncertain',
    })!;
    const visible = voiceBlocks(store.conversations.history(a))
      .get(first.sequence)!
      .map(({ text }) => text)
      .join('');
    expect(visible).toBe('Die Druckerei sucht neues Papier. Es soll matt sein. Was empfiehlst du?');
    expect(store.conversations.titles.question(a, answer)).toBe(visible);
  } finally {
    store.close();
  }
});
