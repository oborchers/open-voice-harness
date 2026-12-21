import { expect, test } from 'bun:test';
import { conversationId, OperatorInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Attempt } from '@ovh/core/contracts';
import type { LiveEvent } from '@ovh/core/contracts';
import { FakeLive, gptLiveCapabilities } from '@ovh/live';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { messagesFixture } from './messages-fixture';

function fixture(unacknowledged = false) {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.clock);
  const live = new FakeLive();
  live.inject = () => true;
  Object.assign(live, {
    capabilities: {
      ...gptLiveCapabilities,
      contextInjection: unacknowledged ? 'unacknowledged' : 'acknowledged',
    },
  });
  const playback = new AttentionPlayback({ attention: f.attention, live });
  const event = (value: LiveEvent) => playback.event(value);
  const speech = (text = 'The checks passed.') =>
    event({ type: 'transcript', providerGen: 0, role: 'assistant', text });
  const notify = () => {
    const view = f.messages.notify({ sender: 'worker', text: 'Checks complete.', priority: 'now' });
    expect(playback.inject('now')).toBe(true);
    const attempt = f.messages.get(view.message.id).attempts[0]!;
    return {
      id: view.message.id,
      attemptId: attempt.id,
      read: () => inbox.detail(view.message.id, 0)!.item.readState,
      state: () => f.messages.get(view.message.id).attempts[0]!.state,
      sent: () => event({ type: 'injectSent', providerGen: 0, ids: [attempt.id], mode: 'spoken' }),
      ack: () => event({ type: 'injectAck', providerGen: 0, id: attempt.id, mode: 'spoken' }),
    };
  };
  return { ...f, inbox, live, playback, event, speech, notify };
}

for (const unacknowledged of [false, true]) {
  test(`the model's acceptance reads a handoff and the end of output completes it, unacknowledged=${unacknowledged}`, () => {
    const f = fixture(unacknowledged);
    try {
      const message = f.notify();
      f.speech();
      expect(message.read()).toBe('unread');
      if (unacknowledged) message.sent();
      else message.ack();
      expect(message.read()).toBe('read');
      expect(message.state()).toBe('pending');
      f.playback.ended();
      expect(message.state()).toBe('accepted');
      expect(f.delivery.take('pause')).toBeUndefined();
    } finally {
      f.close();
    }
  });
  test(`hangup before acceptance leaves the handoff unread, unacknowledged=${unacknowledged}`, () => {
    const f = fixture(unacknowledged);
    try {
      const message = f.notify();
      f.event({ type: 'closed', providerGen: 0, reason: 'remote_hangup' });
      f.time.advance(2000);
      f.speech();
      message.ack();
      expect(message.read()).toBe('unread');
      expect(message.state()).toBe('interrupted');
    } finally {
      f.close();
    }
  });
}

test('a rejected injection cannot become read or accepted', () => {
  const f = fixture();
  try {
    f.live.inject = () => false;
    const message = f.notify();
    f.speech();
    expect(message.read()).toBe('unread');
    expect(message.state()).toBe('interrupted');
  } finally {
    f.close();
  }
});

for (const end of ['interruption', 'playback end'] as const)
  test(`a late acknowledgement after ${end} reads the handoff${end === 'interruption' ? ' and keeps the interruption' : ' and completes it'}`, () => {
    const f = fixture();
    try {
      const message = f.notify();
      if (end === 'interruption') {
        f.store.connect(f.sessionId, 'playback');
        f.playback.interrupt('manual');
      } else f.playback.ended();
      expect(message.read()).toBe('unread');
      message.ack();
      expect(message.read()).toBe('read');
      expect(message.state()).toBe(end === 'interruption' ? 'interrupted' : 'accepted');
      // The model's acceptance is stored, also on an interrupted attempt that keeps its retry.
      expect(f.store.record(message.attemptId)).toMatchObject({ data: { accepted: true } });
    } finally {
      f.close();
    }
  });

test('Gemini counts the handoff as accepted when the transport sends it, not before', () => {
  const f = fixture(true);
  try {
    const message = f.notify();
    f.speech();
    expect(message.read()).toBe('unread');
    message.sent();
    expect(message.read()).toBe('read');
    f.event({ type: 'outputEnded', providerGen: 0, observation: 'observed' });
    expect(message.state()).toBe('accepted');
  } finally {
    f.close();
  }
});

test('a late acknowledgement for a displaced pending handoff reads it without touching the other', () => {
  const f = fixture();
  try {
    const first = f.notify();
    const pending = f.store.record(first.attemptId) as Attempt;
    f.delivery.settle(first.attemptId, { outcome: 'ended' });
    const second = f.notify();
    // Exercise overlapping delivery ports with both original attempts still pending.
    f.store.putRecord(pending);
    first.ack();
    expect(first.read()).toBe('read');
    expect(second.read()).toBe('unread');
    expect(second.state()).toBe('pending');
  } finally {
    f.close();
  }
});

for (const resume of ['supported', 'unsupported', 'unverified'] as const)
  for (const phase of ['completed', 'failed'] as const)
    test(`transport renewal keeps a handoff only with preserved context: ${resume}, ${phase}`, () => {
      const f = fixture();
      try {
        Object.assign(f.live.capabilities, { resume });
        const message = f.notify();
        for (const step of ['started', phase] as const)
          f.event({
            type: 'transportRenewed',
            providerGen: 0,
            phase: step,
            reason: 'transport_closed',
            droppedInputMs: 0,
          });
        message.ack();
        expect(message.read()).toBe(
          resume === 'supported' && phase === 'completed' ? 'read' : 'unread',
        );
        expect(message.state()).toBe('pending');
      } finally {
        f.close();
      }
    });

test('one acknowledgement accepts every jointly handed-off task revision', () => {
  const f = fixture();
  try {
    const ids = ['First check', 'Second check'].map((title) => {
      const id = parseId('task', f.ids.next('task'));
      f.store.putRecord({
        id,
        sessionId: f.sessionId,
        conversationId: conversationId(f.sessionId),
        state: 'completed',
        data: {
          agent: 'worker',
          title,
          noticePending: true,
          output: 'Passed',
          finishedAt: f.clock.now(),
        },
      });
      return id;
    });
    expect(f.playback.inject('pause')).toBe(true);
    expect(f.messages.list()).toHaveLength(2);
    f.speech();
    for (const id of ids) expect(f.inbox.detail(id, 0)?.item.readState).toBe('unread');
    const [first] = f.messages.list();
    f.event({
      type: 'injectAck',
      providerGen: 0,
      id: first!.attempts[0]!.id,
      mode: 'spoken',
    });
    for (const id of ids) expect(f.inbox.detail(id, 0)?.item.readState).toBe('read');
    f.playback.ended();
    for (const view of f.messages.list()) expect(view.attempts[0]?.state).toBe('accepted');
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});
