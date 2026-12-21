import { expect, test } from 'bun:test';
import { externalEnvelope } from '@ovh/core';
import type { ExternalEnvelope, ProfileText } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { VoiceIdle } from '../../packages/server/src/ingress/voice-idle';
import { VoiceTaskResults } from '../../packages/server/src/ingress/voice-task-results';
import { effectiveConfig } from '@ovh/core';
import { messagesFixture } from './messages-fixture';

const answer = 'Use the debug build, then restart.';

function setup() {
  const f = messagesFixture();
  const live = new FakeLive();
  const injected: { text: string; mode: string }[] = [];
  live.inject = (envelope: ExternalEnvelope | ProfileText, mode) => {
    injected.push({ text: JSON.stringify(envelope), mode });
    return true;
  };
  const results = new VoiceTaskResults({ store: f.store, sessionId: f.sessionId, live });
  const claim = () =>
    f.store.voice.claim(
      f.sessionId,
      { token: 'call', callId: 'call-call', newStart: true },
      { hash: (value: string) => value },
    );
  let sequence = 0;
  /** A Task result as RemoteMcpTasks writes it: one message with the full text in its transcript. */
  function result(text = answer) {
    const callId = parseId('call', `call_0000000000000000000000000${++sequence}`);
    f.store.putRecord({
      id: callId,
      sessionId: f.sessionId,
      state: 'succeeded',
      data: { scope: 'live:provider', providerGen: 1, name: 'mcp_call', startedAt: f.clock.now() },
    });
    f.messages.toolResult(
      'sessions',
      externalEnvelope(f.store, f.sessionId, {
        id: callId,
        kind: 'tool_result',
        source: 'mcp:sessions/ask_session',
        time: f.clock.now(),
        text,
      }),
      { kind: 'task_reply', callId, source: 'sessions', tool: 'ask_session', state: 'completed' },
    );
    return callId;
  }
  return {
    ...f,
    live,
    results,
    injected,
    claim,
    result,
    done() {
      results.close();
      f.delivery.close();
      f.close();
    },
  };
}

test('a result of the running call reaches the context once, the announcement only points to it', async () => {
  const f = setup();
  try {
    f.claim();
    f.time.advance(10);
    f.results.start();
    f.result();
    await Promise.resolve();
    const attempt = f.delivery.take('pause');
    expect(attempt).toBeDefined();
    const spoken = JSON.stringify(attempt?.envelope);
    expect(spoken).not.toContain('debug build');
    expect(spoken).toContain('sessions');
    const all = [...f.injected.map(({ text }) => text), spoken];
    expect(all.filter((text) => text.includes('debug build'))).toHaveLength(1);
    expect(f.injected.filter(({ mode }) => mode === 'silent')).toHaveLength(1);
    // The full text stays in the transcript, where inbox and conversation read it.
    expect(f.store.snapshot(f.sessionId).messages).toHaveLength(1);
    expect(
      f.store.conversations.since(f.sessionId, 0).filter((entry) => entry.text === answer),
    ).toHaveLength(1);
  } finally {
    f.done();
  }
});

function spokenWith(accept: boolean | 'unsupported') {
  const f = setup();
  if (accept === 'unsupported')
    Object.defineProperty(f.live, 'capabilities', {
      value: { ...f.live.capabilities, contextInjection: 'unsupported' },
    });
  else f.live.inject = () => accept;
  f.claim();
  f.time.advance(10);
  f.results.start();
  f.result();
  return f;
}

test('without silent context support the announcement keeps the full text', async () => {
  const f = spokenWith('unsupported');
  try {
    await Promise.resolve();
    expect(JSON.stringify(f.delivery.take('pause')?.envelope)).toContain('debug build');
  } finally {
    f.done();
  }
});

test('while the silent injection is rejected the announcement keeps the full text', async () => {
  const f = spokenWith(false);
  try {
    await Promise.resolve();
    expect(JSON.stringify(f.delivery.take('pause')?.envelope)).toContain('debug build');
  } finally {
    f.done();
  }
});

test('a new provider connection whose context cannot be filled speaks the full text', async () => {
  const f = spokenWith(true);
  try {
    await Promise.resolve();
    f.store.connect(f.sessionId, 'provider', 'audio');
    f.live.inject = () => false;
    expect(JSON.stringify(f.delivery.take('pause')?.envelope)).toContain('debug build');
  } finally {
    f.done();
  }
});

test('after hangup the message keeps the full text and the inbox text', () => {
  const f = setup();
  try {
    f.claim();
    f.time.advance(10);
    f.store.voice.endCall(f.sessionId);
    f.result();
    expect(f.messages.list('queued')[0]?.details.text).toBe(answer);
    expect(JSON.stringify(f.delivery.take('pause')?.envelope)).toContain('debug build');
  } finally {
    f.done();
  }
});

function idle() {
  const f = setup();
  f.claim();
  f.time.advance(10);
  const profile = effectiveConfig([], false).values.profile;
  const voice = new VoiceIdle({
    store: f.store,
    id: f.sessionId,
    live: f.live,
    profile,
    scheduler: f.scheduler,
    attention: f.attention,
    state: () => ({ ready: true, active: true, away: false, started: true }),
    closeProvider() {},
    openProvider() {},
    signal() {},
  });
  voice.start();
  const states = () => f.store.pendingDelivery(f.sessionId).map(({ state }) => state);
  return {
    ...f,
    voice,
    states,
    done() {
      voice.dispose();
      f.done();
    },
  };
}

test('the pause after the answer frees the queue, without a deadline and whatever receipts arrive', () => {
  const f = idle();
  try {
    f.result('first');
    f.time.advance(600);
    expect(f.states()).toEqual(['pending']);
    f.voice.output();
    f.time.advance(300);
    f.voice.playback({ type: 'media_output', playing: false } as never);
    f.time.advance(1000);
    expect(f.states()).toEqual([]);
    expect(f.messages.list('open')[0]?.message.state).toBe('queued');
    // The ended output blocks a repeat in this call.
    expect(f.messages.list('open')[0]?.attempts[0]).toMatchObject({
      state: 'interrupted',
      data: { spoken: true },
    });
  } finally {
    f.done();
  }
});

test('an answer that begins after 1.5 s holds the next message, and both are spoken in turn', () => {
  const f = idle();
  try {
    f.result('first');
    f.result('second');
    const spoken = () =>
      f.injected.filter(({ mode, text }) => mode === 'spoken' && /first|second/.test(text));
    f.time.advance(600);
    f.time.advance(1500);
    // The provider is still preparing its first answer: nothing else is handed over.
    expect(f.states()).toEqual(['pending']);
    expect(spoken()).toHaveLength(1);
    expect(spoken()[0]?.text).toContain('first');
    f.voice.output();
    f.time.advance(2000);
    f.voice.playback({ type: 'media_output', playing: false } as never);
    f.time.advance(1500);
    expect(spoken()).toHaveLength(2);
    expect(spoken()[1]?.text).toContain('second');
    f.voice.output();
    f.time.advance(2000);
    f.voice.playback({ type: 'media_output', playing: false } as never);
    f.time.advance(1500);
    expect(f.states()).toEqual([]);
    expect(f.messages.list('open').map(({ message }) => message.state)).toEqual([
      'queued',
      'queued',
    ]);
  } finally {
    f.done();
  }
});

test('output that is running holds the queue, however long, and its end releases it', () => {
  const f = idle();
  try {
    f.result('first');
    f.time.advance(600);
    expect(f.states()).toEqual(['pending']);
    f.voice.output();
    for (let i = 0; i < 20; i++) {
      f.time.advance(10000);
      f.voice.output();
    }
    expect(f.states()).toEqual(['pending']);
    f.voice.playback({ type: 'media_output', playing: false } as never);
    f.time.advance(1000);
    expect(f.states()).toEqual([]);
  } finally {
    f.done();
  }
});

test('an interruption by the user earns exactly one new attempt', () => {
  const f = setup();
  try {
    const playback = new AttentionPlayback({ attention: f.attention, live: f.live });
    f.result('first');
    for (const round of [1, 2]) {
      expect(playback.inject('pause')).toBe(true);
      playback.interrupt('speech');
      playback.confirmInterruption();
      expect(f.store.pendingDelivery(f.sessionId)).toEqual([]);
      expect(
        f.store.deliveryAttempts(f.sessionId, f.messages.list('open')[0]!.message.id),
      ).toHaveLength(round);
    }
    expect(playback.inject('pause')).toBe(false);
  } finally {
    f.done();
  }
});

test('a result written while the call idles reaches the context first, the announcement only points to it', () => {
  const f = idle();
  try {
    f.results.start();
    f.time.advance(600);
    f.result();
    const spoken = f.injected.filter(({ mode }) => mode === 'spoken');
    expect(f.injected.filter(({ text }) => text.includes('debug build'))).toHaveLength(1);
    expect(f.injected.find(({ text }) => text.includes('debug build'))?.mode).toBe('silent');
    expect(spoken.length).toBeGreaterThan(0);
  } finally {
    f.done();
  }
});

test('a result that the announcement already spoke in full is not injected again', async () => {
  const f = setup();
  try {
    f.claim();
    f.time.advance(10);
    let accept = false;
    f.live.inject = (envelope: ExternalEnvelope | ProfileText, mode) => {
      f.injected.push({ text: JSON.stringify(envelope), mode });
      return mode === 'silent' ? accept : true;
    };
    f.results.start();
    f.result();
    await Promise.resolve();
    expect(JSON.stringify(f.delivery.take('pause')?.envelope)).toContain('debug build');
    const tries = f.injected.length;
    accept = true;
    f.results.event();
    expect(f.injected).toHaveLength(tries);
  } finally {
    f.done();
  }
});

test('an item that was never sent does not hold the queue past the first pause', () => {
  const f = setup();
  try {
    Object.defineProperty(f.live, 'capabilities', {
      value: { ...f.live.capabilities, contextInjection: 'unacknowledged' },
    });
    const playback = new AttentionPlayback({ attention: f.attention, live: f.live });
    f.result('first');
    expect(playback.inject('pause')).toBe(true);
    expect(playback.open).toBe(true);
    expect(f.store.pendingDelivery(f.sessionId)).toHaveLength(1);
    playback.release();
    expect(playback.open).toBe(false);
    expect(f.store.pendingDelivery(f.sessionId)).toEqual([]);
  } finally {
    f.done();
  }
});

test.each([
  [
    'a rejected command',
    { type: 'error', code: 'provider_command_rejected', message: 'overloaded' },
  ],
  ['a failed response', { type: 'providerEvent', eventType: 'response.failed', status: 'failed' }],
  [
    'a cancelled response',
    { type: 'providerEvent', eventType: 'response.cancelled', status: 'cancelled' },
  ],
])('%s after the handoff frees the queue at once, without a timer', (_name, event) => {
  const f = idle();
  try {
    f.result('first');
    f.result('second');
    f.time.advance(600);
    expect(f.states()).toEqual(['pending']);
    f.voice.deliveryEvent({ ...event, providerGen: 1 } as never);
    expect(f.states()).toEqual([]);
    expect(f.messages.list('open')[0]?.message.state).toBe('queued');
    f.time.advance(600);
    const spoken = f.injected.filter(({ mode, text }) => mode === 'spoken' && /second/.test(text));
    expect(spoken).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('a late status of the interrupted response does not end the new attempt', () => {
  const f = idle();
  try {
    f.result('first');
    f.time.advance(600);
    const status = (responseId: string, state?: string) =>
      f.voice.deliveryEvent({
        type: 'providerEvent',
        providerGen: 1,
        eventType: 'x',
        responseId,
        ...(state ? { status: state } : {}),
      } as never);
    // The model answers, the user interrupts, the old answer is still on its way out.
    status('old');
    f.voice.output();
    f.voice.interrupted('speech', true);
    f.voice.playback({ type: 'media_output', playing: false } as never);
    f.time.advance(2000);
    f.result('second');
    f.time.advance(1000);
    expect(f.states()).toEqual(['pending']);
    status('old', 'cancelled');
    expect(f.states()).toEqual(['pending']);
    // Only a failure of the answer to the new handoff ends it.
    status('new');
    status('new', 'cancelled');
    expect(f.states()).toEqual([]);
  } finally {
    f.done();
  }
});
