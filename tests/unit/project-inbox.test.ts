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
    expect(inbox.detail(earlier, 0)?.item.readState).toBe('unread');
    if (!('nextCursor' in first)) throw new Error('Inbox cursor is missing');
    const next = read.read({ ...recap, cursor: first.nextCursor });
    if (!('results' in first) || !('results' in next))
      throw new Error('Inbox outcome pages are missing');
    expect(first).toMatchObject({ total: 8 });
    expect(first.results.items).toHaveLength(5);
    expect(next.results.items).toHaveLength(3);
    expect(next).toMatchObject({ results: { nextOffset: null } });
    const ids = [...first.results.items, ...next.results.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(8);
    expect(ids[0]).toBe(id);
    expect(ids).toContain(earlier);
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
    const reply = (after: number) => f.store.conversations.inbox.voiceReply(f.sessionId, after);
    const start = f.store.inbox.lastSequence(f.sessionId);
    const one = add('Keep the ', 'speech');
    const two = add('sign -4.', 'speech');
    expect(reply(start)).toBe('Keep the sign -4.');
    expect(reply(one)).toBeUndefined();
    add('Separate contribution.', 'other');
    expect(reply(start)).toBeUndefined();
    const connection = f.store.inbox.lastSequence(f.sessionId);
    add('Different connection.', 'speech', 2);
    expect(reply(two)).toBeUndefined();
    const before = f.store.inbox.lastSequence(f.sessionId);
    add('Missing ');
    add('identity.');
    expect(reply(before)).toBeUndefined();
    expect(reply(connection)).toBeUndefined();
    const turn = f.store.inbox.lastSequence(f.sessionId);
    f.store.transcript(f.sessionId, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'played',
      text: 'Which value?',
    });
    const answer = f.store.transcript(f.sessionId, {
      role: 'user',
      origin: 'voice',
      hearing: 'received',
      text: 'Use four.',
    })!;
    // Earlier contributions end at the model turn. A later model preamble does not move it.
    expect(reply(start)).toBe('Use four.');
    f.store.transcript(f.sessionId, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'One moment.',
    });
    expect(reply(start)).toBe('Use four.');
    expect(answer.sequence).toBeGreaterThan(turn);
    const first = add('Use ', 'typed-mix');
    f.store.transcript(f.sessionId, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'A typed correction.',
    });
    add('five.', 'typed-mix');
    expect(first).toBeGreaterThan(answer.sequence);
    expect(reply(start)).toBeUndefined();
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
  const addResult = () => {
    const id = parseId('task', f.ids.next('task'));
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
    return id;
  };
  const ids = Array.from({ length: count }, addResult);
  f.store.voice.endCall(source);
  const model = new ProjectInbox(f.messages);
  const operator = new OperatorInbox(f.store, '/test', f.clock);
  return { ...f, ids, model, operator, addResult };
}

test('recap delivers all unread results regardless of call end, then only history repeats them', () => {
  const f = olderResultsFixture(3);
  try {
    expect(f.operator.status().unreadCount).toBe(3);
    const start = f.store.watermark();
    const first = f.model.read(recap);
    expect(first).toMatchObject({
      total: 3,
      results: { items: [...f.ids].reverse().map((id) => ({ id })), nextOffset: null },
      nextCursor: null,
    });
    expect(first).not.toHaveProperty('olderUnread');
    expect(f.model.read({ ...recap, id: f.ids[0]! })).toMatchObject({
      available: true,
      text: 'Checks passed.',
    });
    expect(f.model.read(recap)).toMatchObject({ total: 0, results: { items: [] } });
    expect(f.operator.status().unreadCount).toBe(0);
    expect(f.store.events(start).filter((event) => event.type === 'inbox.changed')).toHaveLength(1);
    expect(f.model.read({ ...recap, view: 'history' })).toMatchObject({
      results: { items: [...f.ids].reverse().map((id) => ({ id })) },
    });
  } finally {
    f.close();
  }
});

test('unread pages use a stable cursor while delivered entries become read', () => {
  const f = olderResultsFixture(13);
  try {
    const first = f.model.read(recap);
    if (!('nextCursor' in first)) throw new Error('Inbox cursor is missing');
    expect(first.results.items).toHaveLength(5);
    expect(first.total).toBe(13);
    expect(f.operator.status().unreadCount).toBe(8);
    const arrived = f.addResult();
    const second = f.model.read({ ...recap, cursor: first.nextCursor });
    if (!('nextCursor' in second)) throw new Error('Inbox cursor is missing');
    const third = f.model.read({ ...recap, cursor: second.nextCursor });
    if (!('nextCursor' in third)) throw new Error('Inbox cursor is missing');
    expect(second.results.items).toHaveLength(5);
    expect(third.results.items).toHaveLength(3);
    const items = [...first.results.items, ...second.results.items, ...third.results.items];
    expect(items.map(({ id }) => id)).toEqual([...f.ids].reverse());
    expect(new Set(items.map(({ id }) => id)).size).toBe(13);
    expect(third.nextCursor).toBeNull();
    expect(f.operator.status().unreadCount).toBe(1);
    expect(f.model.read(recap)).toMatchObject({ results: { items: [{ id: arrived }] } });
    expect(f.operator.status().unreadCount).toBe(0);
    expect(f.model.read({ ...recap, view: 'history' })).toMatchObject({
      results: { nextOffset: 5 },
    });
    f.operator.setRead(f.ids[0]!, {
      readState: 'unread',
      readRevision: f.operator.detail(f.ids[0]!, 0)!.item.readRevision!,
    });
    expect(f.operator.status().unreadCount).toBe(1);
    f.model.read(recap);
    expect(f.operator.status().unreadCount).toBe(0);
  } finally {
    f.close();
  }
});

test('the deprecated outcome cursor alias still bounds unread results', () => {
  const f = olderResultsFixture(7);
  try {
    const first = f.model.read(recap);
    if (!('nextCursor' in first)) throw new Error('Inbox cursor is missing');
    const next = f.model.read({ ...recap, older_before: first.nextCursor!.resultsBefore });
    expect(next).toMatchObject({
      results: {
        items: f.ids
          .slice(0, 2)
          .reverse()
          .map((id) => ({ id })),
      },
    });
    expect(f.operator.status().unreadCount).toBe(0);
  } finally {
    f.close();
  }
});
