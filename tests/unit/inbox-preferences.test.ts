import { expect, test } from 'bun:test';
import { conversationId, OperatorInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { migration15 } from '../../packages/core/src/migrations/015';
import { migrations } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { harness, clock } from './helpers';

function fixture() {
  const f = harness();
  const source = f.store.create('/folder').id;
  const inbox = new OperatorInbox(f.store, '/folder', clock);
  const notice = (text: string, sessionId = source) => {
    const id = parseId('msg', f.ids.next('msg'));
    f.store.putRecord({
      id,
      sessionId,
      state: 'accepted',
      data: {
        type: 'notify',
        principal: 'fixture',
        sender: 'Desk',
        text,
        createdAt: clock.now(),
      },
    });
    return id;
  };
  const result = () => {
    const id = parseId('task', f.ids.next('task'));
    f.store.putRecord({
      id,
      sessionId: source,
      conversationId: conversationId(source),
      state: 'completed',
      data: { agent: 'Worker', title: 'Checks', output: 'Done', finishedAt: clock.now() },
    });
    return id;
  };
  return { ...f, source, inbox, notice, result };
}

test('upgrade preserves unknown earlier revisions without deriving personal evidence from heard messages', () => {
  const f = fixture();
  try {
    const notice = f.notice('Earlier');
    const result = f.result();
    // Reconstruct the preceding schema, then execute the registered upgrade against real source rows.
    f.db.exec(`DROP TABLE inbox_read_preferences; PRAGMA user_version=${migration15.version - 1}`);
    initializeVersionedSchema(
      f.db,
      migrations.filter(({ version }) => version <= migration15.version),
    );
    for (const id of [notice, result])
      expect(f.inbox.detail(id, 0)?.item.readState).toBe('unknown');
    expect(f.inbox.status()).toMatchObject({ unreadCount: 0 });
    const added = f.notice('Later');
    expect(f.inbox.detail(added, 0)?.item.readState).toBe('unread');
    expect(f.inbox.status()).toMatchObject({ unreadCount: 1 });
    expect(f.inbox.readAll()).toMatchObject({ unreadCount: 0 });
    expect(f.inbox.detail(notice, 0)?.item.readState).toBe('read');
    expect(f.store.record(notice)?.state).toBe('accepted');
    expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    f.store.conversations.remove(f.source);
    expect(f.db.query('SELECT * FROM inbox_read_preferences').all()).toEqual([]);
  } finally {
    f.store.close();
  }
});

test('preferences respect folder boundaries, server order, no-op writes and deleted sources', () => {
  const f = fixture();
  try {
    const id = f.notice('Here');
    const other = f.notice('Elsewhere', f.store.create('/other').id);
    expect(f.inbox.setRead(other, { readState: 'read', readRevision: 0 })).toBeUndefined();
    const start = f.store.watermark();
    f.inbox.page('notice', null);
    f.inbox.detail(id, 0);
    f.inbox.status();
    expect(f.store.watermark()).toBe(start);
    expect(f.db.query('SELECT * FROM inbox_read_preferences').all()).toEqual([]);
    f.inbox.setRead(id, { readState: 'read', readRevision: 0 });
    const first = f.store.watermark();
    f.inbox.setRead(id, { readState: 'read', readRevision: 0 });
    expect(f.store.watermark()).toBe(first);
    f.inbox.setRead(id, { readState: 'unread', readRevision: 0 });
    expect(f.inbox.detail(id, 0)?.item.readState).toBe('unread');
    expect(f.store.events(start).filter((event) => event.type === 'inbox.changed')).toHaveLength(2);
    f.inbox.readAll();
    const all = f.store.watermark();
    f.inbox.readAll();
    expect(f.store.watermark()).toBe(all);
    expect(new OperatorInbox(f.store, '/other', clock).status()).toMatchObject({ unreadCount: 1 });
    f.store.conversations.remove(f.source);
    expect(f.inbox.setRead(id, { readState: 'unread', readRevision: 0 })).toBeUndefined();
    expect(f.inbox.status()).toMatchObject({ unreadCount: 0 });
  } finally {
    f.store.close();
  }
});

test('folder inbox invalidation crosses conversations without exposing their transcript', () => {
  const f = fixture();
  try {
    const second = f.store.create('/folder').id;
    const foreign = f.store.create('/other').id;
    const start = f.store.watermark();
    f.store.transcript(f.source, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'Private history',
    });
    f.notice('Available');
    f.notice('Wrong folder', foreign);
    const events = f.store.events(start, 100, second, { folder: '/folder', inbox: true });
    expect(events.map((event) => [event.type, event.data])).toEqual([['inbox.changed', {}]]);
    expect(f.store.events(start, 100, second, { folder: '/folder' })).toEqual([]);
    expect(
      f.store.events(start, 100, undefined, {
        folder: '/folder',
        own: { owner: 'other', principal: 'token:other' },
      }),
    ).toEqual([]);
  } finally {
    f.store.close();
  }
});
