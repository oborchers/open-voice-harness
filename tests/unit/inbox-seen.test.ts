import { expect, test } from 'bun:test';
import { conversationId, OperatorInbox } from '@ovh/core';
import { parseId, type InboxSeenReport } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';

function fixture() {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
  const notice = () =>
    f.messages.notify({ sender: 'worker', priority: 'silent', text: 'An update.' }).message.id;
  const state = (id: string) => inbox.detail(id, 0)!.item.readState;
  return { ...f, inbox, notice, state };
}

test('what the user saw is read, and an open question stays open', () => {
  const f = fixture();
  try {
    const notice = f.notice();
    const question = f.messages.ask({
      sender: 'worker',
      question: 'Continue?',
      idempotency_key: 'ask',
    }).message.id;
    const before = f.store.watermark();
    const report: InboxSeenReport = {
      items: [
        { id: notice, readRevision: 0 },
        { id: question, readRevision: 0 },
      ],
    };
    expect(f.inbox.seen(report).items).toMatchObject([
      { id: notice, readState: 'read' },
      { id: question, readState: 'read' },
    ]);
    expect(f.inbox.status().unreadCount).toBe(0);
    expect(f.inputs.list()).toHaveLength(1);
    expect(f.store.events(before).map(({ type }) => type)).toContain('inbox.changed');
    // Reading stays reachable, and a repeated report changes nothing.
    expect(f.inbox.page('question', null, 'read').items).toMatchObject([{ id: question }]);
    const after = f.store.watermark();
    f.inbox.seen(report);
    expect(f.store.watermark()).toBe(after);
  } finally {
    f.close();
  }
});

test('seeing an entry keeps an unread choice and says so', () => {
  const f = fixture();
  try {
    const id = f.notice();
    f.inbox.setRead(id, { readState: 'read', readRevision: 0 });
    f.inbox.setRead(id, { readState: 'unread', readRevision: 0 });
    expect(f.inbox.seen({ items: [{ id, readRevision: 0 }] }).items).toMatchObject([
      { id, readState: 'unread' },
    ]);
    expect(f.state(id)).toBe('unread');
  } finally {
    f.close();
  }
});

test('an unread choice for a new version holds although an older version was read', () => {
  const f = fixture();
  try {
    const writer = { kind: 'client', name: 'content-agent' } as const;
    const text = f.store.artifacts.create(f.sessionId, {
      id: parseId('art', f.ids.next('art')),
      title: 'Draft',
      text: 'One',
      changedBy: writer,
    });
    f.inbox.seen({ items: [{ id: text.id, readRevision: 1 }] });
    f.store.artifacts.change(text, { revision: 1, text: 'Two' }, writer);
    f.inbox.setRead(text.id, { readState: 'unread', readRevision: 2 });
    f.inbox.seen({ items: [{ id: text.id, readRevision: 2 }] });
    expect(f.state(text.id)).toBe('unread');
  } finally {
    f.close();
  }
});

test('an earlier entry of unknown status becomes read once the user saw it', () => {
  const f = fixture();
  try {
    const id = f.notice();
    f.db.query("INSERT INTO inbox_read_preferences VALUES(?,0,'unknown')").run(id);
    expect(f.inbox.seen({ items: [{ id, readRevision: 0 }] }).items).toMatchObject([
      { id, readState: 'read' },
    ]);
  } finally {
    f.close();
  }
});

test('an older version and an unknown entry are ignored', () => {
  const f = fixture();
  try {
    const id = parseId('task', f.ids.next('task'));
    f.store.putRecord({
      id,
      sessionId: f.sessionId,
      conversationId: conversationId(f.sessionId),
      state: 'completed',
      data: { agent: 'worker', title: 'Report', output: 'Done', finishedAt: f.clock.now() },
    });
    const shown = f.inbox.page('result', null).items[0]!.readRevision!;
    f.store.transcript(f.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      taskId: id,
      text: 'Updated',
      toolEvent: { kind: 'agent_result', tool: 'agent_submit', state: 'completed' },
    });
    const unknown = parseId('msg', f.ids.next('msg'));
    const report: InboxSeenReport = {
      items: [
        { id, readRevision: shown },
        { id: unknown, readRevision: 0 },
      ],
    };
    expect(f.inbox.seen(report).items).toEqual([]);
    expect(f.state(id)).toBe('unread');
  } finally {
    f.close();
  }
});
