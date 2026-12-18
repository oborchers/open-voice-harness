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

test('retrieval preserves questions and delivery evidence while accepting an uncertain notice', async () => {
  const f = messagesFixture();
  try {
    const deferred = f.messages.notify({ sender: 'worker', text: 'Later.', priority: 'pause' });
    f.delivery.defer(deferred.message.id);
    const heard = f.messages.notify({ sender: 'worker', text: 'Heard.', priority: 'pause' });
    const played = f.delivery.take('pause')!;
    f.delivery.settle(played.attemptId, { outcome: 'uncertain' });
    f.messages.save(f.messages.get(heard.message.id), 'heard');
    const uncertain = f.messages.notify({
      sender: 'worker',
      text: 'Uncertain.',
      priority: 'pause',
    });
    const attempt = f.delivery.take('pause')!;
    f.delivery.settle(attempt.attemptId, { outcome: 'uncertain' });
    const ended = f.messages.notify({ sender: 'worker', text: 'Ended.', priority: 'pause' });
    const view = f.messages.get(ended.message.id);
    view.details.callEnded = true;
    f.messages.save(view, 'uncertain');
    const question = f.messages.ask({
      sender: 'worker',
      question: 'Continue?',
      idempotency_key: 'read',
    });
    const read = conversationUpdates(f.messages, f.inputs);
    read({ view: 'notice_history', id: null, offset: null });
    read({ view: 'questions', id: null, offset: null });
    expect(f.messages.get(deferred.message.id).details.deferred).toBe(true);
    expect(f.messages.get(deferred.message.id).message.state).toBe('queued');
    expect(f.messages.get(heard.message.id).message.state).toBe('heard');
    expect(f.messages.get(uncertain.message.id).message.state).toBe('context_accepted');
    expect(f.messages.get(uncertain.message.id).attempts[0]!.state).toBe('uncertain');
    expect(f.messages.get(ended.message.id).message.state).toBe('uncertain');
    expect(f.messages.get(question.message.id).message.state).toBe('queued');
    await f.messages.answer(question.message.id, 'Yes');
    expect(f.messages.get(question.message.id).message.state).toBe('answered');
  } finally {
    f.close();
  }
});
