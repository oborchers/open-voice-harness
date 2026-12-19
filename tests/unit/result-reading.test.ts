import { expect, test } from 'bun:test';
import { conversationId, externalEnvelope, OperatorInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { messagesFixture } from './messages-fixture';

function fixture() {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
  const taskId = parseId('task', f.ids.next('task'));
  const task = {
    id: taskId,
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'completed' as const,
    data: {
      agent: 'worker',
      title: 'Write report',
      noticePending: true,
      output: 'Done',
      finishedAt: f.time.clock.now(),
    },
  };
  f.store.putRecord(task);
  const read = () => inbox.page('result', null).items[0]!.readState;
  return { ...f, inbox, taskId, task, read };
}

function toolReplyFixture() {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
  const id = parseId('call', f.ids.next('call'));
  const time = f.clock.now();
  f.store.putRecord({
    id,
    sessionId: f.sessionId,
    state: 'succeeded',
    data: {
      scope: 'live:1',
      providerCallId: 'original',
      providerGen: 1,
      name: 'ask_session',
      input: {},
      remoteTask: {
        server: 'fixture',
        endpoint: 'fixture',
        account: 'fixture',
        tool: 'ask_session',
        state: 'completed',
        taskId: 'remote-task',
        createdAt: time,
        result: { text: 'The other session answered.' },
      },
    },
  });
  const notify = (state: 'completed' | 'input_required', text: string) =>
    f.messages.toolResult(
      'fixture',
      externalEnvelope(f.store, f.sessionId, {
        id,
        kind: 'tool_result',
        source: 'fixture',
        time,
        text,
      }),
      { kind: 'task_reply', state, source: 'fixture', tool: 'ask_session', callId: id },
    );
  const read = () => inbox.page('result', null).items[0]!.readState;
  return { ...f, inbox, notify, read };
}

test('a remote tool reply is read on model acceptance with the speaker off', () => {
  const f = toolReplyFixture();
  try {
    f.notify('completed', 'The other session answered.');
    const item = f.delivery.take('pause')!;
    f.store.voice.setSound(f.sessionId, true);
    expect(f.read()).toBe('unread');
    const start = f.store.watermark();
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    expect(f.read()).toBe('read');
    expect(f.inbox.status().unreadCount).toBe(0);
    expect(f.store.events(start).some((event) => event.type === 'inbox.changed')).toBe(true);
    f.delivery.settle(item.attemptId, { outcome: 'interrupted' });
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('a remote tool reply sent to the transport without model acceptance stays unread', () => {
  const f = toolReplyFixture();
  try {
    f.notify('completed', 'The other session answered.');
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'transportAccepted' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

for (const outcome of ['accepted', 'modelResponded'] as const)
  test(`${outcome} for a request for input leaves a later reply to the same call unread`, () => {
    const f = toolReplyFixture();
    try {
      f.notify('input_required', 'The other session needs input.');
      const item = f.delivery.take('pause')!;
      f.notify('completed', 'The other session answered.');
      f.delivery.settle(item.attemptId, { outcome });
      expect(f.read()).toBe('unread');
    } finally {
      f.close();
    }
  });

for (const outcome of ['accepted', 'modelResponded'] as const)
  test(`${outcome} for an older agent notice leaves the newer result unread`, () => {
    const f = fixture();
    try {
      const item = f.delivery.take('pause')!;
      const original = f.inbox.page('result', null).items[0]!;
      f.store.transcript(f.sessionId, {
        role: 'agent',
        origin: 'agent',
        hearing: 'uncertain',
        taskId: f.taskId,
        text: 'Updated',
        toolEvent: { kind: 'agent_result', tool: 'agent_submit', state: 'completed' },
      });
      f.delivery.settle(item.attemptId, { outcome });
      const updated = f.inbox.page('result', null).items[0]!;
      expect(updated.readRevision).toBeGreaterThan(original.readRevision!);
      expect(updated.readState).toBe('unread');
      expect(
        f.store.conversations.inbox.preferences.state(original.id, original.readRevision!),
      ).toBe('read');
    } finally {
      f.close();
    }
  });

test('model acceptance marks a manually unread revision read again', () => {
  const f = fixture();
  try {
    const original = f.inbox.page('result', null).items[0]!;
    f.inbox.setRead(original.id, { readState: 'read', readRevision: original.readRevision! });
    f.inbox.setRead(original.id, { readState: 'unread', readRevision: original.readRevision! });
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('an accepted silent notice is read without a response from the assistant', () => {
  const f = messagesFixture();
  try {
    const inbox = new OperatorInbox(f.store, '/test', f.clock);
    const notice = f.messages.notify({ sender: 'worker', priority: 'silent', text: 'An update.' });
    const item = f.delivery.take('silent')!;
    expect(inbox.detail(notice.message.id, 0)?.item.readState).toBe('unread');
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    expect(inbox.detail(notice.message.id, 0)?.item.readState).toBe('read');
  } finally {
    f.close();
  }
});

for (const outcome of ['accepted', 'modelResponded'] as const)
  test(`a question becomes read and remains open on ${outcome}`, () => {
    const f = messagesFixture();
    try {
      const inbox = new OperatorInbox(f.store, '/test', f.clock);
      const question = f.messages.ask({
        sender: 'worker',
        question: 'Continue?',
        idempotency_key: 'ask',
      });
      const item = f.delivery.take('pause')!;
      expect(inbox.detail(question.message.id, 0)?.item.readState).toBe('unread');
      f.delivery.settle(item.attemptId, { outcome });
      expect(inbox.detail(question.message.id, 0)?.item.readState).toBe('read');
      expect(f.inputs.list()).toHaveLength(1);
    } finally {
      f.close();
    }
  });

for (const outcome of ['accepted', 'modelResponded'] as const)
  for (const boundary of ['call', 'provider'] as const)
    test(`${outcome} from a prior ${boundary} cannot read a result`, () => {
      const f = fixture();
      try {
        const item = f.delivery.take('pause')!;
        if (boundary === 'provider') f.store.connect(f.sessionId, 'provider');
        else
          f.store.claimVoice(
            f.sessionId,
            f.store.session(f.sessionId).clientGen,
            { token: 'next', newStart: true },
            { hash: (text) => text },
          );
        f.delivery.settle(item.attemptId, { outcome });
        expect(f.read()).toBe('unread');
      } finally {
        f.close();
      }
    });

test('a tool result is read on the observed speech and hangup timing without an acknowledgement', () => {
  const f = toolReplyFixture();
  try {
    const live = new FakeLive();
    live.inject = () => true;
    const playback = new AttentionPlayback({
      attention: f.attention,
      live,
      now: () => Date.parse(f.clock.now()),
    });
    const speech = (text: string) =>
      playback.event({
        type: 'transcript',
        providerGen: 0,
        role: 'assistant',
        text,
      });
    speech('The report is still running.');
    f.time.advance(5700);
    f.notify('completed', 'The report passed all checks.');
    playback.inject('pause');
    const attempt = f.messages.list()[0]!.attempts[0]!;
    f.time.advance(1700);
    speech('The report passed.');
    expect(f.read()).toBe('read');
    f.time.advance(3100);
    playback.interrupt('speech');
    f.time.advance(700);
    playback.ended();
    f.time.advance(700);
    playback.disconnected();
    expect(f.read()).toBe('read');
    expect(f.store.record(attempt.id)?.state).toBe('uncertain');
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});
