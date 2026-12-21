import { afterEach, expect, test } from 'bun:test';
import { conversationId, ProjectInbox, Tokens } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { MessageData, SessionId } from '@ovh/core/contracts';
import { digest } from './helpers';
import { messagesFixture } from './messages-fixture';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
const input = { view: 'shared_notices', topic: null, id: null, offset: null } as const;

function fixture() {
  const f = messagesFixture();
  cleanup.push(() => f.close());
  const tokens = new Tokens(f.db, digest, f.ids);
  const origin = f.store.create('/test').id;
  const inbox = new ProjectInbox(f.messages);
  return {
    ...f,
    tokens,
    origin,
    inbox,
    notice(
      principal: string,
      extra: Partial<
        Pick<MessageData, 'sharedTopic' | 'taskId' | 'text' | 'noticeInvalidation' | 'expiresAt'>
      > = {},
      session = origin,
    ) {
      const id = parseId('msg', f.ids.next('msg'));
      f.store.putRecord({
        id,
        sessionId: session,
        state: 'accepted',
        data: {
          type: 'notify',
          principal,
          sender: 'Planner',
          createdAt: f.clock.now(),
          sourceRef: 'source_11111111111111111111111111111111',
          priority: 'silent',
          text: 'Today in Mainz.',
          ...extra,
        },
      });
      return id;
    },
    available(id: string, topic: string | null = null) {
      return inbox.read({ ...input, id, topic });
    },
    transition(principal: string, configuredDigest: string | null = null) {
      f.db
        .query('INSERT INTO transition_message_senders VALUES(?,?)')
        .run(principal, configuredDigest);
      f.store.messageAccess.setMode('transition');
    },
  };
}

for (const route of ['grant', 'transition'] as const) {
  for (const kind of ['issued', 'configured', 'oauth'] as const) {
    test(`${kind} ${route} notice reads recheck credentials for filtered and unfiltered details`, () => {
      const f = fixture();
      const secret = 'simulated-fixture-token-value-123456789';
      let id: string;
      if (kind === 'issued') id = f.tokens.register(secret, 'Planner');
      else if (kind === 'configured') {
        f.tokens.configure(secret);
        id = f.tokens.configuredOwner()!;
      } else {
        id = 'fixture-client';
        f.db
          .query('INSERT INTO oauth_clients VALUES(?,?,1,?)')
          .run(id, Date.parse(f.clock.now()) / 1000 + 3600, 'simulated');
      }
      const principal = `${kind === 'oauth' ? 'oauth' : 'token'}:${id}`;
      if (route === 'grant') {
        // Configured principals can have persisted grants but gain no new mutation rights.
        f.db.query('INSERT INTO standalone_message_grants VALUES(?,?)').run(principal, f.origin);
      } else f.transition(principal, kind === 'configured' ? digest.hash(secret) : null);
      const tagged = f.notice(principal, { sharedTopic: 'location' });
      const untagged = f.notice(principal);
      for (const topic of [null, 'LOCATION'])
        expect(f.available(tagged, topic)).toMatchObject({ available: true, source: 'Planner' });
      expect(f.available(untagged)).toMatchObject({ available: true, topic: null });
      expect(f.available(untagged, 'location')).toMatchObject({ available: false });
      if (kind === 'issued') {
        f.tokens.rotate(id, secret + '-rotated');
        expect(f.available(tagged)).toMatchObject({ available: true });
        f.tokens.revoke(id);
      } else if (kind === 'configured') f.tokens.revoke('configured');
      else f.db.query('DELETE FROM oauth_clients WHERE id=?').run(id);
      for (const topic of [null, 'location'])
        expect(f.available(tagged, topic)).toMatchObject({ available: false });
      expect(f.inbox.read({ ...input, view: 'notice_history', id: tagged })).toMatchObject({
        available: false,
      });
      expect(
        f.store.conversations.inbox.notices({
          reader: 'operator',
          folder: '/test',
          session: null,
          id: tagged,
          now: f.clock.now(),
          history: true,
          offset: 0,
        }),
      ).toHaveLength(1);
    });
  }
}

test('transition disablement, configured replacement and moved grants remove origin access', () => {
  const f = fixture();
  const secret = 'simulated-fixture-token-value-123456789';
  f.tokens.configure(secret);
  const principal = `token:${f.tokens.configuredOwner()!}`;
  f.transition(principal, digest.hash(secret));
  const notice = f.notice(principal);
  expect(f.available(notice)).toMatchObject({ available: true });
  f.store.messageAccess.setMode('restricted');
  expect(f.available(notice)).toMatchObject({ available: false });
  f.store.messageAccess.setMode('transition');
  f.tokens.configure(undefined);
  expect(f.available(notice)).toMatchObject({ available: false });
  f.tokens.configure(secret);
  expect(f.available(notice)).toMatchObject({ available: true });
  f.tokens.configure(secret + '-replacement');
  expect(f.available(notice)).toMatchObject({ available: false });

  const issued = `token:${f.tokens.register(secret, 'Planner')}`;
  f.store.messageAccess.set(issued, f.origin);
  const shared = f.notice(issued, { sharedTopic: 'location' });
  f.store.messageAccess.set(issued, f.store.create('/test').id);
  for (const topic of [null, 'location'])
    expect(f.available(shared, topic)).toMatchObject({ available: false });
  f.store.messageAccess.set(issued, null);
  expect(f.available(shared)).toMatchObject({ available: false });
});

test('task notices require the authorized task in the original conversation, including legacy backend ownership', () => {
  const f = fixture();
  const owner = f.tokens.register('owner-fixture-token-value-123456789', 'Worker');
  const impostor = f.tokens.register('other-fixture-token-value-123456789', 'Other');
  const task = parseId('task', f.ids.next('task'));
  const put = (sessionId: SessionId, data: object) =>
    f.store.putRecord({
      id: task,
      sessionId,
      conversationId: conversationId(sessionId),
      state: 'completed',
      data: { agent: 'Worker', title: 'Plan today', finishedAt: f.clock.now(), ...data },
    });
  put(f.origin, { requester: owner });
  const allowed = f.notice(`token:${owner}`, { taskId: task });
  const denied = f.notice(`token:${impostor}`, { taskId: task });
  expect(f.available(allowed)).toMatchObject({ available: true });
  expect(f.available(denied)).toMatchObject({ available: false });
  const wrongOrigin = f.notice(`token:${owner}`, { taskId: task }, f.store.create('/test').id);
  expect(f.available(wrongOrigin)).toMatchObject({ available: false });
  put(f.origin, { principal: 'Worker' });
  expect(f.available(allowed)).toMatchObject({ available: true });
  const duplicate = f.tokens.register('duplicate-fixture-token-1234567890', 'Worker');
  expect(f.available(allowed)).toMatchObject({ available: false });
  f.tokens.revoke(duplicate);
  expect(f.available(allowed)).toMatchObject({ available: true });
  f.tokens.revoke(owner);
  expect(f.available(allowed)).toMatchObject({ available: false });
});

test('current facts exclude invalidations after handoff while explicit history preserves validity and long details', () => {
  const f = fixture();
  const principal = `token:${f.tokens.register('planner-fixture-token-value-123456789', 'Planner')}`;
  f.store.messageAccess.set(principal, f.origin);
  const long = 'Mainz and its surroundings. '.repeat(400);
  const current = f.notice(principal, { text: long });
  const first = f.available(current);
  if (!('text' in first)) throw new Error('Missing notice detail');
  const next = f.inbox.read({ ...input, id: current, offset: first.nextOffset });
  if (!('text' in next)) throw new Error('Missing continuation');
  const last = f.inbox.read({ ...input, id: current, offset: next.nextOffset });
  if (!('text' in last)) throw new Error('Missing last continuation');
  expect(first.text + next.text + last.text).toBe(long);
  const invalid = [
    { noticeInvalidation: { reason: 'superseded' as const, at: f.clock.now() } },
    { noticeInvalidation: { reason: 'withdrawn' as const, at: f.clock.now() } },
    { expiresAt: f.clock.now() },
  ];
  for (const extra of invalid) {
    const id = f.notice(principal, extra);
    expect(f.available(id)).toMatchObject({ available: false });
    expect(f.inbox.read({ ...input, id, view: 'notice_history' })).toMatchObject({
      available: true,
      validity: extra.noticeInvalidation?.reason ?? 'expired',
    });
  }
  const runtime = f.notice('runtime');
  expect(f.available(runtime)).toMatchObject({ available: false });
  const other = f.notice(principal, {}, f.store.create('/other-folder').id);
  expect(f.available(other)).toMatchObject({ available: false });
  f.db.query('DELETE FROM conversations WHERE session_id=?').run(f.origin);
  expect(f.available(current)).toMatchObject({ available: false });
});

test('OAuth task ownership survives token rotation but not client expiry or revocation', () => {
  const f = fixture();
  const client = 'oauth:task-client';
  f.db
    .query('INSERT INTO oauth_clients VALUES(?,?,1,?)')
    .run('task-client', Date.parse(f.clock.now()) / 1000 + 3600, 'simulated');
  const task = parseId('task', f.ids.next('task'));
  f.store.putRecord({
    id: task,
    sessionId: f.origin,
    conversationId: conversationId(f.origin),
    state: 'running',
    data: { agent: 'Worker', title: 'Plan today', requester: client },
  });
  const notice = f.notice(client, { taskId: task, sharedTopic: 'location' });
  expect(f.available(notice)).toMatchObject({ available: true });
  // Refresh and rotation preserve the OAuth client principal, not the access token.
  f.db.query('UPDATE oauth_clients SET expires=expires+3600 WHERE id=?').run('task-client');
  expect(f.available(notice, 'location')).toMatchObject({ available: true });
  f.db
    .query('UPDATE oauth_clients SET expires=? WHERE id=?')
    .run(Date.parse(f.clock.now()) / 1000, 'task-client');
  expect(f.available(notice)).toMatchObject({ available: false });
  f.db.query('DELETE FROM oauth_clients WHERE id=?').run('task-client');
  expect(f.available(notice, 'location')).toMatchObject({ available: false });
});
