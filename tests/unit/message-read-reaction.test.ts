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
  const playback = new AttentionPlayback({
    attention: f.attention,
    live,
    now: () => Date.parse(f.clock.now()),
  });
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
  test(`new speech reads a handoff without proving playback, unacknowledged=${unacknowledged}`, () => {
    const f = fixture(unacknowledged);
    try {
      const message = f.notify();
      if (unacknowledged) message.sent();
      expect(message.read()).toBe('unread');
      f.speech();
      expect(message.read()).toBe('read');
      f.playback.ended();
      expect(message.state()).toBe('uncertain');
      expect(f.delivery.take('pause')).toBeUndefined();
    } finally {
      f.close();
    }
  });
  test(`hangup before a response leaves the handoff unread, unacknowledged=${unacknowledged}`, () => {
    const f = fixture(unacknowledged);
    try {
      const message = f.notify();
      if (unacknowledged) message.sent();
      f.event({ type: 'closed', providerGen: 0, reason: 'remote_hangup' });
      f.time.advance(2000);
      f.speech();
      message.ack();
      expect(message.read()).toBe('unread');
      expect(message.state()).toBe('uncertain');
    } finally {
      f.close();
    }
  });
}

test('the observed timing reads a result while delivery remains uncertain after hangup', () => {
  const f = fixture();
  try {
    f.speech('I am waiting for the checks.');
    f.time.advance(5700);
    const message = f.notify();
    f.time.advance(1700);
    f.speech();
    expect(message.read()).toBe('read');
    f.time.advance(3100);
    f.playback.interrupt('speech');
    f.time.advance(700);
    f.playback.ended();
    f.time.advance(700);
    f.playback.disconnected();
    expect(message.read()).toBe('read');
    expect(message.state()).toBe('uncertain');
  } finally {
    f.close();
  }
});

test('continuous fragments of speech already running at handoff do not count', () => {
  const f = fixture();
  try {
    f.speech('The previous answer');
    f.time.advance(100);
    const message = f.notify();
    for (let i = 0; i < 5; i++) {
      f.time.advance(500);
      f.speech(' continues.');
    }
    f.playback.interrupt('speech');
    expect(message.read()).toBe('unread');
    expect(message.state()).toBe('uncertain');
    f.time.advance(1000);
    f.speech('Now the result.');
    expect(message.read()).toBe('read');
    expect(message.state()).toBe('uncertain');
  } finally {
    f.close();
  }
});

for (const end of ['interruption', 'playback end'] as const)
  test(`a late acknowledgement after ${end} reads without changing the delivery outcome`, () => {
    const f = fixture();
    try {
      const message = f.notify();
      if (end === 'interruption') {
        f.store.connect(f.sessionId, 'playback');
        f.playback.interrupt('manual');
      } else f.playback.ended();
      const state = message.state();
      expect(message.read()).toBe('unread');
      message.ack();
      expect(message.read()).toBe('read');
      expect(message.state()).toBe(state);
    } finally {
      f.close();
    }
  });

test('Gemini speech before the queued handoff is sent does not read it', () => {
  const f = fixture(true);
  try {
    const message = f.notify();
    f.speech();
    expect(message.read()).toBe('unread');
    message.sent();
    f.speech('The old turn continues.');
    expect(message.read()).toBe('unread');
    f.event({ type: 'outputEnded', providerGen: 0, observation: 'observed' });
    f.event({ type: 'outputStarted', providerGen: 0, observation: 'observed' });
    expect(message.read()).toBe('read');
    expect(message.state()).toBe('uncertain');
  } finally {
    f.close();
  }
});

test('new audio counts without captions, while empty captions and user speech do not', () => {
  const f = fixture();
  try {
    const message = f.notify();
    f.speech(' ');
    f.event({ type: 'transcript', providerGen: 0, role: 'user', text: 'Hello.' });
    expect(message.read()).toBe('unread');
    f.event({
      type: 'audio',
      providerGen: 0,
      audio: '6APoAw==',
      segment: 0,
      position: 0,
      attribution: 'unknown',
    });
    expect(message.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('a rejected injection cannot become read through later model speech', () => {
  const f = fixture();
  try {
    f.live.inject = () => false;
    const message = f.notify();
    f.speech();
    expect(message.read()).toBe('unread');
    expect(message.state()).toBe('uncertain');
  } finally {
    f.close();
  }
});

test('a late acknowledgement for a displaced pending handoff changes only its read state', () => {
  const f = fixture();
  try {
    const first = f.notify();
    const pending = f.store.record(first.attemptId) as Attempt;
    f.delivery.settle(first.attemptId, { outcome: 'uncertain' });
    const second = f.notify();
    // Exercise overlapping delivery ports with both original attempts still pending.
    f.store.putRecord(pending);
    first.ack();
    expect(first.read()).toBe('read');
    expect(f.store.record(first.attemptId)).toEqual(pending);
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
        f.speech();
        expect(message.read()).toBe(
          resume === 'supported' && phase === 'completed' ? 'read' : 'unread',
        );
        expect(message.state()).toBe('pending');
      } finally {
        f.close();
      }
    });

test('one model response reads every jointly handed-off task revision without proving delivery', () => {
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
    for (const id of ids) expect(f.inbox.detail(id, 0)?.item.readState).toBe('read');
    f.playback.ended();
    for (const view of f.messages.list()) expect(view.attempts[0]?.state).toBe('uncertain');
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});
