import { expect, test } from 'bun:test';
import { conversationUpdates, ProjectInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';

function start(f: ReturnType<typeof messagesFixture>, token: string) {
  f.store.claimVoice(
    f.sessionId,
    f.store.session(f.sessionId).clientGen,
    { token, newStart: true },
    { hash: (text) => text },
  );
}

for (const kind of ['notify', 'ask', 'request'] as const) {
  test(`${kind} stored between calls reaches the next call and becomes read on acceptance`, () => {
    const f = messagesFixture();
    try {
      start(f, 'first');
      f.store.voice.endCall(f.sessionId);
      f.time.advance(1);
      if (kind === 'request') {
        f.inputs.add(
          {
            requestId: parseId('req', f.ids.next('req')),
            source: 'worker',
            correlationId: 'between',
            kind: 'input',
            question: 'Continue?',
            details: {},
            options: [],
          },
          () => Promise.resolve(),
        );
      } else if (kind === 'ask') {
        f.messages.ask({ sender: 'worker', question: 'Continue?', idempotency_key: 'between' });
      } else {
        f.messages.notify({ sender: 'worker', text: 'Ready.', priority: 'pause' });
      }
      expect(f.store.pendingDelivery(f.sessionId)).toHaveLength(0);
      start(f, 'second');
      const delivery = f.delivery.take('pause');
      expect(delivery).toBeDefined();
      f.delivery.settle(delivery!.attemptId, { outcome: 'accepted' });
      const view = f.messages.list()[0]!;
      expect(view.attempts).toHaveLength(1);
      expect(view.attempts[0]!.data.accepted).toBe(true);
      if (kind !== 'request')
        expect(f.store.conversations.inbox.preferences.state(view.message.id, 0)).toBe('read');
      expect(f.inputs.list()).toHaveLength(kind === 'notify' ? 0 : 1);
    } finally {
      f.close();
    }
  });
}

for (const path of ['conversation', 'inbox'] as const) {
  test(`${path} retrieval accepts a queued between-call notice without claiming playback`, () => {
    const f = messagesFixture();
    try {
      start(f, 'first');
      f.store.voice.endCall(f.sessionId);
      f.db.query('INSERT INTO standalone_message_grants VALUES(?,?)').run('local', f.sessionId);
      const notice = f.messages.notify({ sender: 'worker', text: 'Ready.', priority: 'pause' });
      start(f, 'second');
      if (path === 'conversation') {
        conversationUpdates(
          f.messages,
          f.inputs,
        )({ view: 'notices', offset: null, id: notice.message.id });
      } else {
        new ProjectInbox({
          ports: { ...f.messages.ports, sessionId: f.store.create('/test').id },
          answer: (id, text) => f.messages.answer(id, text),
        }).read({
          view: 'shared_notices',
          offset: null,
          id: notice.message.id,
          topic: null,
        });
      }
      expect(f.store.conversations.inbox.preferences.state(notice.message.id, 0)).toBe('read');
      expect(f.messages.get(notice.message.id).message.state).toBe('context_accepted');
      expect(f.messages.get(notice.message.id).attempts).toHaveLength(0);
      expect(f.delivery.take('pause')).toBeUndefined();
    } finally {
      f.close();
    }
  });
}
