import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  InboxDetail,
  InboxItem,
  InboxKind,
  InboxPage,
  InboxReadInput,
  InboxStatus,
  MessageView,
  SessionId,
} from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { clock } from '../../packages/server/src/platform/runtime';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function fixture() {
  const options = workspace('');
  let modelCalls = 0;
  const start = () =>
    startTestRuntime(options, {
      textModel: {
        turn() {
          modelCalls++;
          return Promise.reject(new Error('Inbox activity must never call a model'));
        },
      },
    });
  let runtime = start();
  cleanup.push(() => runtime.close());
  function request(path: string, init?: RequestInit) {
    return fetch(new URL(path, runtime.url), init);
  }
  async function send(token: string, action: string, input: object): Promise<MessageView> {
    return body(
      await request(`/v1/messages/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
  }
  return {
    get runtime() {
      return runtime;
    },
    get modelCalls() {
      return modelCalls;
    },
    restart() {
      runtime.close();
      runtime = start();
    },
    request,
    lookup: (id: string, offset = 0) => request(`/v1/inbox/${id}?offset=${offset}`),
    hide: (id: string) => request(`/v1/inbox/${id}/hide`, { method: 'PUT' }),
    async page(
      kind: InboxKind,
      cursor?: string,
      device = 'Desktop fixture',
      readState?: 'unread' | 'read',
    ): Promise<InboxPage> {
      const params = new URLSearchParams({ kind });
      if (readState) params.set('readState', readState);
      if (cursor) params.set('cursor', cursor);
      const response = await request(`/v1/inbox?${params}`, { headers: { 'User-Agent': device } });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      return body(response);
    },
    sender(session: SessionId) {
      const conversation_id = conversationId(session);
      const token = createToken(options, 'Desk');
      return {
        token,
        notice: (text: string, input: object = {}) =>
          send(token, 'notify', {
            sender: 'Desk',
            text,
            priority: 'silent',
            shared_topic: 'location',
            conversation_id,
            idempotency_key: text,
            ...input,
          }),
        question: (key: string, input: object = {}) =>
          send(token, 'ask', {
            sender: 'Desk',
            question: 'Which branch?',
            wait_seconds: 0,
            conversation_id,
            idempotency_key: key,
            ...input,
          }),
        get: (id: string) => send(token, 'get', { message_id: id }),
      };
    },
    async recall<T>(
      view: InboxReadInput['view'],
      offset = 0,
      id: string | null = null,
      cursor?: InboxReadInput['cursor'],
    ) {
      const topic = view === 'recap' ? null : 'LOCATION';
      const views = {
        recap: 'unread',
        shared_notices: 'notices',
        notice_history: 'notice_history',
      };
      const response = await runtime.tools.invoke(
        'status',
        statusArgs(id, {
          view: id ? null : (views[view as keyof typeof views] ?? view),
          topic,
          offset,
          cursor: cursor ?? null,
        }),
      );
      const { result, status } = JSON.parse(response.text) as { result: T; status: string };
      expect(status).toBe('succeeded');
      return result;
    },
  };
}

async function body<T>(response: Response): Promise<T> {
  const json: unknown = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${JSON.stringify(json)}`);
  return json as T;
}

async function allItems(
  f: ReturnType<typeof fixture>,
  kind: InboxKind,
  device?: string,
  readState?: 'unread' | 'read',
) {
  const rows: InboxItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await f.page(kind, cursor, device, readState);
    expect(page.items.length).toBeLessThanOrEqual(5);
    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  expect(new Set(rows.map(({ id }) => id)).size).toBe(rows.length);
  return rows;
}

type RecallPage = { items: Pick<InboxItem, 'id' | 'preview'>[] };
type Recap = { questions: RecallPage; nextCursor: InboxReadInput['cursor'] };

function handedOffDelivery(f: ReturnType<typeof fixture>, { message }: MessageView) {
  const { store, messages } = f.runtime;
  store.putRecord({
    id: parseId('att', messages.ports.ids.next('att')),
    sessionId: message.sessionId,
    state: 'interrupted',
    data: {
      messageId: message.id,
      callId: 'call-1',
      providerGen: 1,
      playbackEpoch: 0,
      createdAt: clock.now(),
      accepted: true,
      spoken: true,
    },
  });
}

async function weekNotices(f: ReturnType<typeof fixture>, origin: SessionId, week: number) {
  const left = f.sender(origin);
  const right = f.sender(origin);
  const old = await left.notice('Berlin', { key: 'city' });
  handedOffDelivery(f, old);
  const due = await left.notice('Borken', { key: 'city', expires_in: week });
  const other = await right.notice('Bremen', { key: 'city' });
  const ids = [old.message.id, due.message.id, other.message.id];
  for (let n = 0; n < 48; n++) {
    const peer = n % 2 ? left : right;
    ids.push((await peer.notice(`Update ${n}`, { expires_in: 3600 })).message.id);
  }
  const questions = [];
  for (let n = 0; n < 8; n++) {
    const peer = n % 2 ? left : right;
    const { message } = await peer.question(`branch-${n}`, {
      ...(n === 0 && { expires_in: week }),
      options: [{ id: 'release', label: 'Release branch' }],
    });
    if (n > 0) questions.push(message.id);
  }
  return { left, right, old, due, other, ids, questions };
}

async function verifyAfterCleanup(
  f: ReturnType<typeof fixture>,
  seeded: Awaited<ReturnType<typeof weekNotices>>,
  sourceBefore: MessageView,
  device: string,
) {
  const { old, due, other, ids, questions, left } = seeded;
  const { id } = old.message;
  expect((await allItems(f, 'notice', device)).map((item) => item.id).sort()).toEqual(
    ids.filter((notice) => notice !== id).sort(),
  );
  expect((await allItems(f, 'question', device)).map((item) => item.id).sort()).toEqual(
    [...questions].sort(),
  );
  expect(await left.get(id)).toEqual(sourceBefore);
  expect((await f.lookup(id)).status).toBe(404);
  const current = await f.recall<RecallPage>('shared_notices');
  expect(current.items.map(({ id }) => id)).toEqual([other.message.id]);
  expect(await f.recall('notice_history', 0, id)).toMatchObject({
    text: 'Berlin',
    validity: 'superseded',
  });
  expect(await f.recall('notice_history', 0, due.message.id)).toMatchObject({
    text: 'Borken',
    validity: 'expired',
  });
  expect(f.modelCalls).toBe(0);
}

test('operator cleanup persists across devices and restart while one week of source history remains intact', async () => {
  const week = 7 * 86400;
  let now = Date.now() - week * 1000;
  const timer = spyOn(clock, 'now').mockImplementation(() => new Date(now).toISOString());
  cleanup.push(() => timer.mockRestore());
  const f = fixture();
  const origin = f.runtime.messages.ports.sessionId;
  const folder = f.runtime.store.session(origin).folder;
  const selected = f.runtime.store.create(folder).id;
  const seeded = await weekNotices(f, origin, week);
  const { old, due, other, ids, questions, left } = seeded;
  now += week * 1000 - 1;
  f.restart();
  expect(
    (await f.recall<RecallPage>('shared_notices')).items.map(({ preview }) => preview).sort(),
  ).toEqual(['Borken', 'Bremen']);
  now++;
  f.restart();

  const notices = await allItems(f, 'notice');
  expect(notices.map(({ id }) => id)).toEqual([...ids].sort().reverse());
  for (const kind of ['notice', 'result']) {
    expect((await f.request(`/v1/inbox?kind=${kind}&cursor=invalid`)).status).toBe(400);
  }
  expect((await f.request('/v1/inbox')).status).toBe(400);
  expect((await f.request(`/v1/inbox/${old.message.id}?offset=-1`)).status).toBe(400);
  const { id } = old.message;
  const oldItem = notices.find((item) => item.id === id);
  expect(oldItem).toMatchObject({
    source: 'Desk',
    sourceRef: old.details.sourceRef!,
    origin: { conversationId: conversationId(origin) },
    validity: 'superseded',
    delivery: 'accepted',
  });
  const otherItem = notices.find((item) => item.id === other.message.id);
  expect(otherItem).toMatchObject({
    source: 'Desk',
    sourceRef: other.details.sourceRef!,
    validity: 'current',
  });
  expect(other.details.sourceRef).not.toBe(old.details.sourceRef);
  expect(notices.find((item) => item.id === due.message.id)).toMatchObject({ validity: 'expired' });
  const question = await body<InboxDetail>(await f.lookup(questions[0]!));
  expect(question).toMatchObject({ optionLabels: ['Release branch'], text: 'Which branch?' });
  expect((await f.hide(other.message.id)).status).toBe(409);
  expect((await f.hide(questions[0]!)).status).toBe(404);
  expect(
    (
      await f.request('/v1/inbox?kind=notice', {
        headers: { Authorization: `Bearer ${left.token}` },
      })
    ).status,
  ).toBe(403);

  let sourceBefore = await left.get(id);
  expect(await body(await f.hide(id))).toEqual({ id, hidden: true });
  expect(await body(await f.hide(id))).toEqual({ id, hidden: true });
  await verifyAfterCleanup(f, seeded, sourceBefore, 'Phone fixture');
  sourceBefore = await left.get(id);
  expect(sourceBefore.message.state).toBe('accepted');
  f.restart();
  await verifyAfterCleanup(f, seeded, sourceBefore, 'Desktop fixture');
  expect(f.runtime.store.conversations.selected(folder)).toBe(selected);

  const historical: string[] = [];
  for (let offset = 0; offset < ids.length; offset += 5) {
    const page = await f.recall<RecallPage>('notice_history', offset);
    historical.push(...page.items.map(({ id }) => id));
  }
  expect(historical.sort()).toEqual([...ids].sort());
  const first = await f.recall<Recap>('recap');
  const arrived = await left.question('arrived-between-pages');
  const second = await f.recall<Recap>('recap', 0, null, first.nextCursor);
  expect([...first.questions.items, ...second.questions.items].map(({ id }) => id).sort()).toEqual(
    [...questions].sort(),
  );
  expect(await f.recall('recap')).toMatchObject({
    questions: { items: [{ id: arrived.message.id }] },
  });
  expect(await f.recall('recap')).toMatchObject({ questions: { items: [] } });
});

test('operator details link identical outcomes to their exact entries and handle deleted origins', async () => {
  const f = fixture();
  const { store, messages } = f.runtime;
  const source = messages.ports.sessionId;
  const folder = store.session(source).folder;
  const output = 'A recorded result. '.repeat(280);
  const tasks = [];
  for (let n = 0; n < 7; n++) {
    const id = parseId('task', messages.ports.ids.next('task'));
    store.putRecord({
      id,
      sessionId: source,
      conversationId: conversationId(source),
      state: 'completed',
      data: { agent: 'Worker', title: 'Run checks', finishedAt: clock.now(), output },
    });
    tasks.unshift(id);
  }
  const origin = store.create(folder).id;
  const notice = await f.sender(origin).notice('Temporary origin');
  const selected = store.create(folder).id;
  const results = await allItems(f, 'result');
  expect(results.map(({ id }) => id)).toEqual(tasks);
  expect(new Set(results.map(({ origin }) => origin.sequence)).size).toBe(tasks.length);
  const result = await body<InboxDetail>(await f.lookup(tasks[0]!));
  const tail = await body<InboxDetail>(await f.lookup(tasks[0]!, result.nextOffset));
  expect(result.item.origin).toEqual(results[0]!.origin);
  expect(result.text + tail.text).toBe(output);
  expect(tail.nextOffset).toBeUndefined();
  expect((await f.hide(tasks[0]!)).status).toBe(400);
  const open = await body<InboxDetail>(await f.lookup(notice.message.id));
  expect(open.item.origin.conversationId).toBe(conversationId(origin));
  expect(
    (
      await f.request(`/v1/conversations/${conversationId(origin)}`, {
        method: 'DELETE',
        headers: { 'Idempotency-Key': 'delete-origin' },
      })
    ).status,
  ).toBe(200);
  expect((await f.lookup(notice.message.id)).status).toBe(404);
  expect(await allItems(f, 'notice')).toEqual([]);
  expect(f.runtime.store.conversations.selected(folder)).toBe(selected);
  expect(f.modelCalls).toBe(0);
});

test('reading task notices distinguishes model acceptance from playback and retains the task link', async () => {
  const f = fixture();
  const { messages, store } = f.runtime;
  const { sessionId, ids } = messages.ports;
  const sender = f.sender(sessionId);
  const independent = await sender.notice('Independent notice');
  const id = parseId('task', ids.next('task'));
  store.putRecord({
    id,
    sessionId,
    conversationId: conversationId(sessionId),
    state: 'running',
    data: {
      agent: 'Worker',
      title: 'Plan the route',
      requester: independent.details.principal.replace(/^token:/, ''),
    },
  });
  const first = await sender.notice('Model received the itinerary', {
    task_id: id,
    shared_topic: undefined,
  });
  const second = await sender.notice('The route changed', { task_id: id, shared_topic: undefined });
  for (const [view, state] of [
    [first, 'accepted'],
    [second, 'pending'],
  ] as const) {
    store.putRecord({
      id: parseId('att', ids.next('att')),
      sessionId,
      state,
      data: {
        messageId: view.message.id,
        callId: 'call-1',
        providerGen: 1,
        playbackEpoch: 0,
        createdAt: clock.now(),
        ...(state === 'accepted' && { accepted: true as const }),
      },
    });
  }
  expect((await body<InboxDetail>(await f.lookup(first.message.id))).item).toMatchObject({
    kind: 'notice',
    taskId: id,
    taskTitle: 'Plan the route',
    delivery: 'accepted',
  });
  expect((await body<InboxDetail>(await f.lookup(second.message.id))).item).toMatchObject({
    kind: 'notice',
    taskId: id,
    delivery: 'handed_off',
  });
  expect(await allItems(f, 'result')).toEqual([]);
  expect(store.record(id)?.state).toBe('running');
  expect(f.modelCalls).toBe(0);
});

test('personal preferences synchronize across devices and restart without changing source work', async () => {
  const f = fixture();
  const origin = f.runtime.messages.ports.sessionId;
  const folder = f.runtime.store.session(origin).folder;
  const sender = f.sender(origin);
  f.runtime.store.create(folder);
  f.restart();
  const notice = await sender.notice('Mainz');
  const question = await sender.question('personal-read-question');
  const id = notice.message.id;
  const count = async () => body<{ unreadCount: number }>(await f.request('/v1/inbox/status'));
  const change = (itemId: string, readState: 'read' | 'unread', readRevision = 0) =>
    f.request(`/v1/inbox/${itemId}/read-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readState, readRevision }),
    });
  const original = await sender.get(id);
  expect(await count()).toMatchObject({ unreadCount: 2 });
  expect((await f.page('notice', undefined, 'Phone fixture')).items[0]).toMatchObject({
    readState: 'unread',
    readRevision: 0,
  });
  expect(await sender.get(id)).toEqual(original);
  await f.recall('shared_notices');
  const accepted = await sender.get(id);
  expect(accepted.message.state).toBe('accepted');
  expect(accepted.attempts).toEqual(original.attempts);
  expect(accepted.details.text).toBe(original.details.text);
  expect((await body<InboxDetail>(await f.lookup(id))).item.readState).toBe('read');
  expect(await count()).toMatchObject({ unreadCount: 1 });
  expect((await body<InboxItem>(await change(id, 'unread'))).readState).toBe('unread');
  expect(await count()).toMatchObject({ unreadCount: 2 });
  expect((await body<InboxItem>(await change(id, 'read'))).readState).toBe('read');
  expect((await f.page('notice', undefined, 'Desktop fixture')).items[0]?.readState).toBe('read');
  f.restart();
  expect((await body<InboxDetail>(await f.lookup(id))).item.readState).toBe('read');
  await change(id, 'unread');
  expect((await f.page('notice')).items[0]?.readState).toBe('unread');
  await change(question.message.id, 'read');
  expect((await sender.get(question.message.id)).message.state).not.toBe('answered');
  expect(await sender.get(id)).toEqual(accepted);
  expect(await count()).toMatchObject({ unreadCount: 1 });
  expect(
    (
      await f.request(`/v1/inbox/${id}/read-state`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${sender.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ readState: 'read', readRevision: 0 }),
      })
    ).status,
  ).toBe(403);
  expect((await change(id, 'read', 1)).status).toBe(409);
  expect(
    (await f.request(`/v1/inbox/${id}/read-state`, { method: 'PUT', body: '{}' })).status,
  ).toBe(400);
  expect(f.modelCalls).toBe(0);
});

test('mark all covers old pages atomically while later arrivals and updated results remain unread', async () => {
  const f = fixture();
  const { store, messages } = f.runtime;
  const origin = messages.ports.sessionId;
  const folder = store.session(origin).folder;
  const sender = f.sender(origin);
  for (let n = 0; n < 13; n++) await sender.notice(`Earlier ${n}`);
  const task = parseId('task', messages.ports.ids.next('task'));
  store.putRecord({
    id: task,
    sessionId: origin,
    conversationId: conversationId(origin),
    state: 'unknown',
    data: { agent: 'Worker', title: 'Checks', output: 'Unconfirmed' },
  });
  const result = (await allItems(f, 'result'))[0]!;
  expect(result.readState).toBe('unread');
  expect(await body(await f.request('/v1/inbox/read-all', { method: 'POST' }))).toMatchObject({
    unreadCount: 0,
  });
  const later = await sender.notice('Arrived after mark all');
  f.restart();
  const items = await allItems(f, 'notice', 'Second device');
  expect(items.filter((item) => item.readState === 'unread').map((item) => item.id)).toEqual([
    later.message.id,
  ]);
  expect((await allItems(f, 'result'))[0]?.readState).toBe('read');
  f.runtime.store.putRecord({
    id: task,
    sessionId: origin,
    conversationId: conversationId(origin),
    state: 'completed',
    data: { agent: 'Worker', title: 'Checks', output: 'Completed', finishedAt: clock.now() },
  });
  const updated = (await allItems(f, 'result'))[0]!;
  expect(updated.readState).toBe('unread');
  expect(updated.readRevision).toBeGreaterThan(result.readRevision!);
  expect(
    (
      await f.request(`/v1/inbox/${task}/read-state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ readState: 'read', readRevision: result.readRevision }),
      })
    ).status,
  ).toBe(409);
  expect((await allItems(f, 'result'))[0]?.readState).toBe('unread');
  expect(await body(await f.request('/v1/inbox/status'))).toMatchObject({ unreadCount: 2 });
  expect(f.runtime.store.record(task)?.state).toBe('completed');
  expect(f.runtime.store.conversations.selected(folder)).toBe(origin);
  expect(f.modelCalls).toBe(0);
});

test('sidebar and inbox agree on the local title without copying the first turn into another model context', async () => {
  const f = fixture();
  const { store, messages } = f.runtime;
  const a = messages.ports.sessionId;
  const folder = store.session(a).folder;
  const desk = f.sender(a);
  const title = 'Plan a short trip to Lisbon';
  for (const text of ['Plan a short ', 'trip to Lisbon'])
    store.transcript(a, { role: 'user', text, origin: 'voice', hearing: 'received' });
  const selected = store.create(folder).id;
  f.restart();
  const notice = await desk.notice('Location change');
  const sidebar = f.runtime.store.conversations.get(folder, conversationId(a));
  expect(sidebar.title).toBe(title);
  const item = (await allItems(f, 'notice'))[0]!;
  const detail = await body<InboxDetail>(await f.lookup(notice.message.id));
  const recall = await f.recall<RecallPage>('shared_notices');
  expect(JSON.stringify(recall)).not.toContain(title);
  expect(f.runtime.store.conversations.selected(folder)).toBe(selected);
  expect(f.modelCalls).toBe(0);
  expect(item.origin.title).toBe(sidebar.title);
  expect(detail.item.origin.title).toBe(sidebar.title);
});

test('untitled origins remain distinct from a literal New conversation title', async () => {
  const f = fixture();
  const { store, messages } = f.runtime;
  const a = messages.ports.sessionId;
  const folder = store.session(a).folder;
  const empty = await f.sender(a).notice('Empty origin');
  const b = store.create(folder).id;
  store.conversations.rename(folder, conversationId(b), 'New conversation');
  const named = await f.sender(b).notice('Named origin');
  const c = store.create(folder).id;
  store.transcript(c, {
    role: 'user',
    origin: 'typed',
    text: 'New conversation',
    hearing: 'received',
  });
  const opening = await f.sender(c).notice('Opening origin');
  store.create(folder);
  for (const [view, untitled] of [
    [empty, true],
    [named, false],
    [opening, false],
  ] as const) {
    const detail = await body<InboxDetail>(await f.lookup(view.message.id));
    const listed = (await allItems(f, 'notice')).find((item) => item.id === view.message.id)!;
    expect(listed.origin).toMatchObject({ title: 'New conversation', untitled });
    expect(detail.item.origin).toMatchObject(listed.origin);
    expect(typeof detail.item.origin.sequence).toBe('number');
    expect(detail.item.kind === 'notice' && detail.item.sourceRef).toBe(view.details.sourceRef);
  }
  expect(f.modelCalls).toBe(0);
});

test('filters by read state before paging and counts exactly what the lists show', async () => {
  const f = fixture();
  const origin = f.runtime.messages.ports.sessionId;
  const folder = f.runtime.store.session(origin).folder;
  const sender = f.sender(origin);
  f.runtime.store.create(folder);
  f.restart();
  const sent = [];
  for (let n = 0; n < 8; n++) sent.push(await sender.notice(`Notice ${n}`));
  const read = (id: string) =>
    f.request(`/v1/inbox/${id}/read-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readState: 'read', readRevision: 0 }),
    });
  // Read entries are spread over the newest and the oldest page of the unfiltered list.
  const marked = [sent[0]!, sent[1]!, sent[7]!].map(({ message }) => message.id);
  for (const id of marked) expect((await read(id)).status).toBe(200);

  const unread = await allItems(f, 'notice', undefined, 'unread');
  const done = await allItems(f, 'notice', undefined, 'read');
  expect(unread).toHaveLength(5);
  expect(unread.every((item) => item.readState === 'unread')).toBe(true);
  expect(done.map(({ id }) => id).sort()).toEqual([...marked].sort());
  // The first filtered page is full although the newest unfiltered entries are read.
  expect((await f.page('notice', undefined, undefined, 'read')).items).toHaveLength(3);
  expect((await f.page('notice', undefined, undefined, 'unread')).items).toHaveLength(5);

  const status = await body<InboxStatus>(await f.request('/v1/inbox/status'));
  expect(status).toEqual({
    unreadCount: 5,
    counts: {
      notice: { unread: 5, read: 3 },
      question: { unread: 0, read: 0 },
      result: { unread: 0, read: 0 },
      artifact: { unread: 0, read: 0 },
    },
  });
  expect(status.counts.notice.unread).toBe(unread.length);
  expect(status.counts.notice.read).toBe(done.length);

  await f.request('/v1/inbox/read-all', { method: 'POST' });
  expect(await allItems(f, 'notice', undefined, 'unread')).toEqual([]);
  expect(await allItems(f, 'notice', undefined, 'read')).toHaveLength(8);
  expect((await f.request('/v1/inbox?kind=notice&readState=seen')).status).toBe(400);
  expect((await f.request('/v1/inbox?kind=notice&readState=read&readState=seen')).status).toBe(400);
  expect((await f.request('/v1/inbox?kind=notice&readState=read&readState=read')).status).toBe(400);
});

test('filters questions and results by read state with the counts of their lists', async () => {
  const f = fixture();
  const { store, messages } = f.runtime;
  const origin = messages.ports.sessionId;
  const sender = f.sender(origin);
  const question = await sender.question('filter-question');
  const task = parseId('task', messages.ports.ids.next('task'));
  const finish = (output: string) =>
    store.putRecord({
      id: task,
      sessionId: origin,
      conversationId: conversationId(origin),
      state: 'completed',
      data: { agent: 'Worker', title: 'Checks', output, finishedAt: clock.now() },
    });
  finish('First');
  const read = (id: string, readRevision: number) =>
    f.request(`/v1/inbox/${id}/read-state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readState: 'read', readRevision }),
    });
  const counts = async () => (await body<InboxStatus>(await f.request('/v1/inbox/status'))).counts;
  expect(await counts()).toMatchObject({
    question: { unread: 1, read: 0 },
    result: { unread: 1, read: 0 },
  });
  const first = (await allItems(f, 'result', undefined, 'unread'))[0]!;
  expect((await read(task, first.readRevision!)).status).toBe(200);
  expect((await read(question.message.id, 0)).status).toBe(200);
  expect(await allItems(f, 'result', undefined, 'unread')).toEqual([]);
  expect((await allItems(f, 'result', undefined, 'read')).map(({ id }) => id)).toEqual([task]);
  expect(await allItems(f, 'question', undefined, 'unread')).toEqual([]);
  expect((await allItems(f, 'question', undefined, 'read')).map(({ id }) => id)).toEqual([
    question.message.id,
  ]);
  // New content for the same task is unread again and leaves the read view.
  store.putRecord({
    id: task,
    sessionId: origin,
    conversationId: conversationId(origin),
    state: 'failed',
    data: { agent: 'Worker', title: 'Checks', output: 'Second', finishedAt: clock.now() },
  });
  expect((await allItems(f, 'result', undefined, 'unread')).map(({ id }) => id)).toEqual([task]);
  expect(await allItems(f, 'result', undefined, 'read')).toEqual([]);
  expect(await counts()).toMatchObject({
    question: { unread: 0, read: 1 },
    result: { unread: 1, read: 0 },
  });
});

test('model recap clears unread remote replies from an ended origin call across browser devices', async () => {
  const f = fixture();
  const { store, messages } = f.runtime;
  const origin = messages.ports.sessionId;
  const folder = store.session(origin).folder;
  const ids = Array.from({ length: 3 }, () => parseId('call', messages.ports.ids.next('call')));
  for (const id of ids) {
    store.putRecord({
      id,
      sessionId: origin,
      state: 'succeeded',
      data: {
        scope: 'live:1',
        providerCallId: id,
        providerGen: 1,
        name: 'ask_session',
        input: {},
        remoteTask: {
          server: 'fixture',
          endpoint: 'fixture',
          account: 'fixture',
          tool: 'ask_session',
          state: 'completed',
          taskId: id,
          createdAt: clock.now(),
          result: { text: 'Checks passed.' },
        },
      },
    });
    store.transcript(origin, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      text: 'Checks passed.',
      toolEvent: {
        kind: 'task_reply',
        state: 'completed',
        source: 'fixture',
        tool: 'ask_session',
        callId: id,
      },
    });
  }
  store.voice.endCall(origin);
  const selected = store.create(folder).id;
  f.restart();
  expect(await body(await f.request('/v1/inbox/status'))).toMatchObject({ unreadCount: 3 });
  const start = f.runtime.store.watermark();
  expect(await f.recall('recap')).toMatchObject({
    total: 3,
    results: { items: [...ids].reverse().map((id) => ({ id })) },
    nextCursor: null,
  });
  await f.recall('shared_notices');
  expect(await f.recall('recap')).toMatchObject({ total: 0, results: { items: [] } });
  expect(await body(await f.request('/v1/inbox/status'))).toMatchObject({ unreadCount: 0 });
  expect((await f.page('result', undefined, 'Phone fixture', 'unread')).items).toEqual([]);
  expect((await f.page('result', undefined, 'Desktop fixture', 'read')).items).toHaveLength(3);
  expect(
    f.runtime.store
      .events(start, 100, selected, { folder, inbox: true })
      .filter((e) => e.type === 'inbox.changed'),
  ).toHaveLength(1);
  expect(f.modelCalls).toBe(0);
  f.restart();
  expect(await body(await f.request('/v1/inbox/status'))).toMatchObject({ unreadCount: 0 });
});
