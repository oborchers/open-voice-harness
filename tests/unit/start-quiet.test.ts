import { expect, test } from 'bun:test';
import { conversationId, MessageDelivery } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { voiceSnapshot } from '../../packages/server/src/ingress/voice-context';
import { messagesFixture } from './messages-fixture';

function task(f: ReturnType<typeof messagesFixture>, title = 'Readme') {
  const id = parseId('task', f.ids.next('task'));
  f.store.putRecord({
    id,
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'completed',
    data: {
      title,
      agent: 'worker',
      finishedAt: f.time.clock.now(),
      noticePending: true,
      output: 'Detailed result '.repeat(400),
    },
  });
  return id;
}
for (const state of ['interrupted', 'spoken', 'accepted'] as const) {
  test(`a prior ${state} delivery is retried in a new call only when the model never accepted it`, () => {
    const f = messagesFixture();
    try {
      const taskId = task(f);
      const first = f.delivery.take('pause')!;
      if (state === 'accepted') f.delivery.settle(first.attemptId, { outcome: 'accepted' });
      f.delivery.settle(
        first.attemptId,
        state === 'interrupted' ? { outcome: 'interrupted' } : { outcome: 'ended' },
      );
      if (state !== 'interrupted') expect(f.delivery.take('pause')).toBeUndefined();
      f.store.claimVoice(
        f.sessionId,
        f.store.snapshot(f.sessionId).session.clientGen,
        { token: 'new', callId: 'call-new', newStart: true },
        { hash: (text) => text },
      );
      const next = f.delivery.take('pause');
      if (state === 'accepted') {
        expect(next).toBeUndefined();
        expect(voiceSnapshot(f.store, f.sessionId).messages).toHaveLength(0);
      } else {
        expect(JSON.parse(next!.envelope.text)).toMatchObject({ taskId, title: 'Readme' });
        f.delivery.settle(next!.attemptId, { outcome: 'ended' });
        expect(f.delivery.take('pause')).toBeUndefined();
      }
      expect(f.store.record(taskId)?.data).toMatchObject({
        output: 'Detailed result '.repeat(400),
      });
      expect(
        f.store.conversations.history(f.sessionId).filter((entry) => entry.kind === 'task_notice'),
      ).toMatchObject([{ kind: 'task_notice', taskId }]);
      const fresh = task(f, 'New work');
      const newResult = f.delivery.take('pause')!;
      expect(JSON.parse(newResult.envelope.text)).toMatchObject({
        taskId: fresh,
        title: 'New work',
        state: 'completed',
      });
      expect(newResult.envelope.text).not.toContain('Detailed result');
    } finally {
      f.close();
    }
  });
}
test('never attempted results completed while disconnected are announced once together', () => {
  const f = messagesFixture();
  try {
    task(f);
    task(f, 'Tests');
    f.store.claimVoice(
      f.sessionId,
      f.store.snapshot(f.sessionId).session.clientGen,
      { token: 'new', callId: 'call-new', newStart: true },
      { hash: (text) => text },
    );
    const injections: { text: unknown; mode: string }[] = [];
    const live = new FakeLive();
    live.inject = (text, mode) => injections.push({ text, mode });
    const playback = new AttentionPlayback({
      attention: f.attention,
      live,
      noticeInstructions: 'Give one short status sentence. Details on request.',
    });
    expect(playback.inject('pause')).toBe(true);
    const spoken = injections.filter((item) => item.mode === 'spoken');
    expect(spoken).toHaveLength(1);
    const envelope = spoken[0]!.text as { id: string; text: string };
    expect(JSON.parse(envelope.text)).toEqual({ count: 2, states: { completed: 2 } });
    playback.event({ type: 'injectAck', providerGen: 0, id: envelope.id, mode: 'spoken' });
    expect(
      f.messages
        .list()
        .every(
          (message) =>
            message.attempts[0]?.data &&
            (message.attempts[0].data as { accepted: boolean }).accepted,
        ),
    ).toBe(true);
    f.time.advance(30000);
    expect(f.messages.list().every((message) => message.attempts[0]?.state === 'pending')).toBe(
      true,
    );
    playback.ended();
    expect(playback.inject('pause')).toBe(false);
    expect(f.messages.list().map((message) => message.message.state)).toEqual([
      'accepted',
      'accepted',
    ]);
    expect(f.messages.list().map((message) => message.attempts.length)).toEqual([1, 1]);
    f.delivery.close();
    const restored = new MessageDelivery(f.messages);
    expect(restored.take('pause')).toBeUndefined();
    restored.close();
  } finally {
    f.close();
  }
});
test('new long task results yield a bounded status with details retained for retrieval', () => {
  const f = messagesFixture();
  try {
    f.store.claimVoice(
      f.sessionId,
      f.store.snapshot(f.sessionId).session.clientGen,
      { token: 'new', callId: 'call-new', newStart: true },
      { hash: (text) => text },
    );
    const taskId = task(f);
    const item = f.delivery.take('pause')!;
    expect(JSON.parse(item.envelope.text)).toEqual({
      taskId,
      agent: 'worker',
      title: 'Readme',
      state: 'completed',
    });
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.time.advance(30000);
    expect(f.delivery.take('pause')).toBeUndefined();
    expect(f.messages.list()[0]!.attempts).toHaveLength(1);
    expect(f.store.record(taskId)?.data).toMatchObject({ output: 'Detailed result '.repeat(400) });
  } finally {
    f.close();
  }
});

test('a resumed connection may retry delivery, while a new call keeps the result for lookup', () => {
  const f = messagesFixture();
  const digest = { hash: (text: string) => text };
  try {
    f.store.claimVoice(
      f.sessionId,
      0,
      { token: 'first', callId: 'call-first', newStart: true },
      digest,
    );
    expect(f.store.voice.callId(f.sessionId)).toBe('call-first');
    task(f);
    const first = f.delivery.take('pause')!;
    f.delivery.settle(first.attemptId, { outcome: 'interrupted' });
    const resumed = f.store.claimVoice(
      f.sessionId,
      1,
      { token: 'second', callId: 'call-second', resumeToken: 'first' },
      digest,
    );
    expect(resumed.resumed).toBe(true);
    expect(resumed.session.clientGen).toBe(2);
    expect(f.store.voice.callId(f.sessionId)).toBe('call-first');
    expect(voiceSnapshot(f.store, f.sessionId).messages).toHaveLength(1);
    const retry = f.delivery.take('pause')!;
    expect(retry).toBeDefined();
    expect(f.messages.list()[0]!.attempts.map((attempt) => attempt.data.callId)).toEqual([
      'call-first',
      'call-first',
    ]);
    f.delivery.settle(retry.attemptId, { outcome: 'interrupted' });
    f.store.claimVoice(
      f.sessionId,
      2,
      { token: 'third', callId: 'call-third', newStart: true },
      digest,
    );
    expect(f.store.voice.callId(f.sessionId)).toBe('call-third');
    expect(f.delivery.take('pause')).toBeUndefined();
    expect(voiceSnapshot(f.store, f.sessionId).messages).toHaveLength(0);
    expect(f.messages.list()[0]!.attempts).toHaveLength(2);
    expect(
      f.store.outcomes.page(f.sessionId, {
        boundary: null,
        history: true,
        limit: 5,
        offset: 0,
      }),
    ).toMatchObject([{ state: 'completed', period: 'unclassified' }]);
  } finally {
    f.close();
  }
});
test('previously attempted unanswered questions stay open and answerable on a later call', async () => {
  const f = messagesFixture();
  try {
    const question = f.messages.ask({
      sender: 'worker',
      question: 'Continue?',
      idempotency_key: 'question',
    });
    const attempt = f.delivery.take('pause')!;
    f.delivery.settle(attempt.attemptId, { outcome: 'interrupted' });
    f.store.claimVoice(
      f.sessionId,
      0,
      { token: 'new', callId: 'call-new', newStart: true },
      { hash: (text) => text },
    );
    expect(f.delivery.take('pause')).toBeDefined();
    expect(f.inputs.list()).toHaveLength(1);
    await f.messages.answer(question.message.id, 'Yes');
    expect(f.messages.get(question.message.id).message.state).toBe('answered');
    expect(f.messages.get(question.message.id).details.answer?.text).toBe('Yes');
  } finally {
    f.close();
  }
});
