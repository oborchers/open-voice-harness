import { expect, test } from 'bun:test';
import { conversationId, OperatorInbox, ProjectInbox, Tokens } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { digest } from './helpers';
import { messagesFixture } from './messages-fixture';

const recap = { view: 'recap', id: null, offset: null, topic: null } as const;

test('inbox keeps result IDs across pages and reads the whole saved remote result', () => {
  const f = messagesFixture();
  try {
    const source = f.store.create('/test').id;
    const finishedAt = f.clock.now();
    const earlier = parseId('task', f.ids.next('task'));
    const addTask = (id: typeof earlier) =>
      f.store.putRecord({
        id,
        sessionId: source,
        conversationId: conversationId(source),
        state: 'completed',
        data: { agent: 'worker', title: 'Run checks', finishedAt, output: 'The checks passed.' },
      });
    addTask(earlier);
    f.store.voice.endCall(source);
    for (let n = 0; n < 6; n++) addTask(parseId('task', f.ids.next('task')));

    const id = parseId('call', f.ids.next('call'));
    const output = { text: 'Ergebnis 🎵'.repeat(500) };
    f.store.putRecord({
      id,
      sessionId: source,
      state: 'succeeded',
      data: {
        scope: 'live:1',
        providerCallId: 'original',
        providerGen: 1,
        name: 'check',
        input: {},
        remoteTask: {
          server: 'fixture',
          endpoint: 'fixture',
          account: 'fixture',
          tool: 'check',
          state: 'completed',
          taskId: 'remote-task',
          createdAt: finishedAt,
          result: output,
        },
      },
    });
    f.store.transcript(source, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      text: 'Saved remote result.',
      toolEvent: {
        kind: 'task_reply',
        state: 'completed',
        source: 'fixture',
        tool: 'check',
        callId: id,
      },
    });
    const read = new ProjectInbox(f.messages);
    const inbox = new OperatorInbox(f.store, '/test', f.clock);
    expect(inbox.detail(id, 0)?.item.readState).toBe('unread');
    const first = read.read(recap);
    expect(inbox.detail(id, 0)?.item.readState).toBe('read');
    expect(inbox.detail(earlier, 0)?.item.readState).toBe('read');
    expect(first).toMatchObject({ olderUnread: { items: [{ id: earlier }], total: 1 } });
    const next = read.read({ ...recap, offset: 5 });
    if (!('results' in first) || !('results' in next))
      throw new Error('Inbox outcome pages are missing');
    expect(first).toMatchObject({ results: { nextOffset: 5 } });
    expect(first.results.items).toHaveLength(5);
    expect(next.results.items).toHaveLength(2);
    expect(next).toMatchObject({ results: { nextOffset: null } });
    const ids = [...first.results.items, ...next.results.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(7);
    expect(ids[0]).toBe(id);
    expect(ids).not.toContain(earlier);
    expect(read.read({ ...recap, view: 'history', id: earlier })).toMatchObject({
      available: true,
      text: 'The checks passed.',
      period: 'earlier',
    });
    expect(inbox.detail(earlier, 0)?.item.readState).toBe('read');

    const page = read.read({ ...recap, id });
    if (!('text' in page)) throw new Error('Remote result is unavailable');
    expect(page).toMatchObject({ available: true });
    expect(typeof page.nextOffset).toBe('number');
    const tail = read.read({ ...recap, id, offset: page.nextOffset });
    if (!('text' in tail)) throw new Error('Remote result continuation is unavailable');
    expect(tail).toMatchObject({ available: true, nextOffset: null });
    expect(page.text + tail.text).toBe(JSON.stringify(output));
    expect(read.read({ ...recap, view: 'shared_notices' })).toMatchObject({ items: [] });
    expect(() => read.answer({ answer_ref: f.ids.next('req'), answer: 'yes' })).toThrow(
      'Read the exact inbox question detail',
    );
  } finally {
    f.close();
  }
});

test('a voice reply requires all fragments to belong to one identified contribution', () => {
  const f = messagesFixture();
  try {
    const add = (text: string, inputId?: string, providerGen = 1) =>
      f.store.transcript(f.sessionId, {
        role: 'user',
        origin: 'voice',
        hearing: 'received',
        text,
        providerGen,
        ...(inputId ? { inputId } : {}),
      })!.sequence;
    const reply = (sequences: number[]) =>
      f.store.conversations.inbox.voiceReply(f.sessionId, sequences);
    const one = add('Keep the ', 'speech');
    const two = add('sign -4.', 'speech');
    expect(reply([one, two])).toBe('Keep the sign -4.');
    expect(reply([two])).toBeUndefined();
    const three = add('Separate contribution.', 'other');
    expect(reply([one, two, three])).toBeUndefined();
    expect(reply([one, add('Different connection.', 'speech', 2)])).toBeUndefined();
    expect(reply([add('Missing '), add('identity.')])).toBeUndefined();
    const typed = f.store.transcript(f.sessionId, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'A typed aside.',
    })!.sequence;
    expect(reply([one, typed, two])).toBeUndefined();
  } finally {
    f.close();
  }
});

test('shared notices use stable pages across origins with equal timestamps', () => {
  const f = messagesFixture();
  try {
    const origins = [f.store.create('/test').id, f.store.create('/test').id];
    const tokens = new Tokens(f.db, digest, f.ids);
    const principals = origins.map(
      (_, index) => `token:${tokens.register(`fixture-${index}`.repeat(8), `fixture-${index}`)}`,
    );
    for (const [index, origin] of origins.entries()) {
      f.db
        .query('INSERT INTO standalone_message_grants VALUES(?,?)')
        .run(principals[index]!, origin);
    }
    const newest = [];
    for (let n = 0; n < 7; n++) {
      const index = n % 2;
      const id = parseId('msg', f.ids.next('msg'));
      f.store.putRecord({
        id,
        sessionId: origins[index]!,
        state: 'queued',
        data: {
          type: 'notify',
          sender: 'Fixture',
          principal: principals[index]!,
          standalone: true,
          sharedTopic: 'location',
          priority: 'silent',
          createdAt: f.clock.now(),
          text: `Shared location ${n}`,
        },
      });
      newest.unshift(id);
    }
    const inbox = new ProjectInbox(f.messages);
    const input = { ...recap, view: 'shared_notices', topic: 'Location' } as const;
    const first = inbox.read(input);
    const next = inbox.read({ ...input, offset: 5 });
    if (!('items' in first) || !('items' in next))
      throw new Error('Inbox notice pages are missing');
    expect(first.nextOffset).toBe(5);
    expect(next.nextOffset).toBeNull();
    expect([...first.items, ...next.items].map(({ id }) => id)).toEqual(newest);
  } finally {
    f.close();
  }
});

function olderResultsFixture(count: number) {
  const f = messagesFixture();
  const source = f.store.create('/test').id;
  const ids = Array.from({ length: count }, () => parseId('task', f.ids.next('task')));
  for (const id of ids)
    f.store.putRecord({
      id,
      sessionId: source,
      conversationId: conversationId(source),
      state: 'completed',
      data: {
        agent: 'worker',
        title: 'Run checks',
        output: 'Checks passed.',
        finishedAt: f.clock.now(),
      },
    });
  f.store.voice.endCall(source);
  const model = new ProjectInbox(f.messages);
  const operator = new OperatorInbox(f.store, '/test', f.clock);
  return { ...f, ids, model, operator };
}

test('recap delivers three unread older results without a separate history request', () => {
  const f = olderResultsFixture(3);
  try {
    expect(f.operator.status().unreadCount).toBe(3);
    const start = f.store.watermark();
    const first = f.model.read(recap);
    expect(first).toMatchObject({
      results: { items: [], nextOffset: null },
      olderUnread: {
        total: 3,
        nextBefore: null,
        items: [...f.ids].reverse().map((id) => ({ id, period: 'earlier' })),
      },
    });
    f.model.read({ ...recap, view: 'shared_notices' });
    expect(f.model.read({ ...recap, offset: 5 })).toMatchObject({
      results: { items: [] },
      olderUnread: { items: [], total: 0, nextBefore: null },
    });
    expect(f.operator.status().unreadCount).toBe(0);
    expect(f.store.events(start).filter((event) => event.type === 'inbox.changed')).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('older unread results use a stable revision cursor while delivered entries become read', () => {
  const f = olderResultsFixture(13);
  try {
    const read = (older_before: number | null = null) =>
      f.model.read({ ...recap, older_before }) as {
        olderUnread: { items: { id: string }[]; nextBefore: number | null; total: number };
      };
    const first = read().olderUnread;
    expect(first.items).toHaveLength(5);
    expect(first.total).toBe(13);
    expect(first.nextBefore).toBeNumber();
    expect(f.operator.status().unreadCount).toBe(13 - first.items.length);
    const second = read(first.nextBefore).olderUnread;
    const third = read(second.nextBefore).olderUnread;
    expect(second.items).toHaveLength(5);
    expect(third.items).toHaveLength(3);
    const items = [...first.items, ...second.items, ...third.items];
    expect(items.map(({ id }) => id)).toEqual([...f.ids].reverse());
    expect(new Set(items.map(({ id }) => id)).size).toBe(13);
    expect(third.nextBefore).toBeNull();
    expect(f.operator.status().unreadCount).toBe(0);
    expect(f.model.read({ ...recap, view: 'history' })).toMatchObject({
      results: { nextOffset: 5 },
    });
  } finally {
    f.close();
  }
});
