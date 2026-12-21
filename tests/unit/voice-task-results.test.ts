import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { ExternalEnvelope, ProfileText } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { VoiceRefresh } from '../../packages/server/src/ingress/voice-refresh';
import { VoiceTaskResults } from '../../packages/server/src/ingress/voice-task-results';
import { messagesFixture } from './messages-fixture';

function setup(injection: 'acknowledged' | 'unsupported' = 'acknowledged', early = false) {
  const f = messagesFixture();
  const live = new FakeLive();
  Object.defineProperty(live, 'capabilities', {
    value: { ...live.capabilities, contextInjection: injection },
  });
  const injected: { envelope: ExternalEnvelope | ProfileText; mode: string }[] = [];
  let accept: boolean | 'throw' = true;
  live.inject = (envelope, mode) => {
    if (accept === 'throw') throw new Error('Provider is disconnected');
    injected.push({ envelope, mode });
    return accept;
  };
  const results = new VoiceTaskResults({ store: f.store, sessionId: f.sessionId, live });
  let sequence = 0;
  function outcome(
    state: string,
    startedAt: string | null = f.clock.now(),
    text = 'Use the debug build.',
  ) {
    const callId = parseId('call', `call_0000000000000000000000000${++sequence}`);
    f.store.putRecord({
      id: callId,
      sessionId: f.sessionId,
      state: 'succeeded',
      data: {
        scope: 'live:provider',
        providerGen: 1,
        name: 'mcp_call',
        ...(startedAt === null ? {} : { startedAt }),
      },
    });
    f.store.transcript(f.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'received',
      text,
      toolEvent: { kind: 'task_reply', callId, source: 'sessions', tool: 'ask_session', state },
    } as never);
    return callId;
  }
  if (early) outcome('completed');
  f.store.voice.claim(
    f.sessionId,
    { token: 'call', newStart: true },
    { hash: (value: string) => value },
  );
  f.time.advance(10);
  const flush = () => Promise.resolve();
  return {
    ...f,
    live,
    results,
    injected,
    outcome,
    flush,
    setAccept(value: boolean | 'throw') {
      accept = value;
    },
    done() {
      results.close();
      f.close();
    },
  };
}

test('an outcome of this call goes into the context as one silent tool result', async () => {
  const f = setup();
  try {
    f.results.start();
    const callId = f.outcome('completed');
    await f.flush();
    expect(f.injected).toHaveLength(1);
    expect(f.injected[0]?.mode).toBe('silent');
    expect(JSON.stringify(f.injected[0]?.envelope)).toContain('mcp:sessions/ask_session');
    expect(JSON.stringify(f.injected[0]?.envelope)).toContain(callId);
    expect(JSON.stringify(f.injected[0]?.envelope)).toContain('Use the debug build.');
    f.results.event();
    f.results.start();
    await f.flush();
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('a new provider connection receives the outcome again, once', async () => {
  const f = setup();
  try {
    f.results.start();
    f.outcome('failed', f.clock.now(), 'Task failed.');
    await f.flush();
    f.store.connect(f.sessionId, 'provider', 'audio');
    f.results.start();
    f.results.event();
    expect(f.injected).toHaveLength(2);
  } finally {
    f.done();
  }
});

test('open states, earlier calls and entries before the call stay out of the context', async () => {
  const f = setup('acknowledged', true);
  try {
    f.results.start();
    f.outcome('input_required');
    f.outcome('completed', new Date(Date.parse(f.clock.now()) - 60000).toISOString());
    f.outcome('completed', null);
    await f.flush();
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
});

test('a rejected or lost injection is offered again at the next provider event', async () => {
  const f = setup();
  try {
    f.results.start();
    f.setAccept(false);
    f.outcome('completed');
    await f.flush();
    expect(f.injected).toHaveLength(1);
    f.setAccept('throw');
    f.results.event();
    expect(f.injected).toHaveLength(1);
    f.setAccept(true);
    f.results.event();
    expect(f.injected).toHaveLength(2);
    f.results.event();
    expect(f.injected).toHaveLength(2);
    expect(
      f.store
        .events(0)
        .filter(({ type }) => type === 'live.task_result_context')
        .map(({ data }) => (data as { accepted: boolean }).accepted),
    ).toEqual([false, false, true]);
  } finally {
    f.done();
  }
});

test('nothing is injected without injection support or before the call', async () => {
  const unsupported = setup('unsupported');
  try {
    unsupported.results.start();
    unsupported.outcome('completed');
    await unsupported.flush();
    expect(unsupported.injected).toEqual([]);
  } finally {
    unsupported.done();
  }
  const idle = setup();
  try {
    idle.outcome('completed');
    idle.results.event();
    await idle.flush();
    expect(idle.injected).toEqual([]);
  } finally {
    idle.done();
  }
});

test('a held attention, as with a paused microphone, never delays the silent context', async () => {
  const f = setup();
  try {
    const profile = effectiveConfig([], false).values.profile;
    const refresh = new VoiceRefresh(
      { store: f.store, sessionId: f.sessionId, live: f.live, scheduler: f.scheduler, profile },
      () => true,
    );
    refresh.start();
    f.outcome('completed');
    await f.flush();
    expect(f.injected.filter(({ mode }) => mode === 'silent')).toHaveLength(1);
    refresh.close();
  } finally {
    f.done();
  }
});

test('the transcript is read forward from a cursor and only after a task outcome', async () => {
  const f = setup();
  try {
    const reads: number[] = [];
    const since = f.store.conversations.since.bind(f.store.conversations);
    f.store.conversations.since = (id, sequence) => {
      reads.push(sequence);
      return since(id, sequence);
    };
    f.results.start();
    const speak = (text: string) =>
      f.store.transcript(f.sessionId, { role: 'user', origin: 'voice', hearing: 'heard', text });
    for (let i = 0; i < 20; i++) speak('Hello');
    await f.flush();
    f.results.event();
    expect(reads).toHaveLength(1);
    f.outcome('completed');
    await f.flush();
    expect(reads).toHaveLength(2);
    for (let i = 0; i < 20; i++) speak('Again');
    f.outcome('failed', f.clock.now(), 'Task failed.');
    await f.flush();
    expect(reads).toHaveLength(3);
    expect(reads[2]).toBeGreaterThan(reads[1]!);
    expect(f.injected).toHaveLength(2);
  } finally {
    f.done();
  }
});

test('the refresh of a call starts and stops the outcome delivery', async () => {
  const f = setup();
  try {
    const profile = effectiveConfig([], false).values.profile;
    const refresh = new VoiceRefresh(
      { store: f.store, sessionId: f.sessionId, live: f.live, scheduler: f.scheduler, profile },
      () => false,
    );
    refresh.start();
    f.outcome('completed');
    await f.flush();
    expect(
      f.injected.filter(({ envelope }) => JSON.stringify(envelope).includes('debug build')),
    ).toHaveLength(1);
    refresh.close();
    refresh.start();
    await f.flush();
    expect(
      f.injected.filter(({ envelope }) => JSON.stringify(envelope).includes('debug build')),
    ).toHaveLength(1);
    refresh.close();
    f.outcome('completed', f.clock.now(), 'After the stop.');
    await f.flush();
    expect(
      f.injected.filter(({ envelope }) => JSON.stringify(envelope).includes('After the stop')),
    ).toEqual([]);
  } finally {
    f.done();
  }
});

function evidence() {
  const f = messagesFixture();
  const live = new FakeLive();
  live.inject = () => true;
  let playing = false;
  const playback = new AttentionPlayback({
    attention: f.attention,
    live,
    scheduler: f.scheduler,
    playing: () => playing,
    now: () => Date.parse(f.clock.now()),
  });
  const message = (text: string) => {
    f.messages.toolResult('sessions', {
      id: `call_0000000000000000000000000${text.length}`,
      source: 'mcp:sessions/ask_session',
      kind: 'tool_result',
      time: f.clock.now(),
      text,
    } as never);
  };
  return {
    ...f,
    playback,
    message,
    setPlaying(value: boolean) {
      playing = value;
    },
    states: () => f.store.pendingDelivery(f.sessionId).map(({ state }) => state),
  };
}

test('a handed-off message without playback evidence settles as uncertain after 20 seconds', () => {
  const f = evidence();
  try {
    f.message('first');
    f.playback.inject('pause');
    expect(f.states()).toEqual(['pending']);
    expect(f.delivery.take('pause')).toBeUndefined();
    f.time.advance(19999);
    expect(f.states()).toEqual(['pending']);
    f.time.advance(1);
    expect(f.states()).toEqual([]);
    f.message('second');
    expect(f.delivery.take('pause')).toBeDefined();
  } finally {
    f.playback.disconnected();
    f.close();
  }
});

test('speech and audible output keep the evidence wait open', () => {
  const f = evidence();
  try {
    f.message('first');
    f.playback.inject('pause');
    f.time.advance(15000);
    f.playback.event({ type: 'transcript', providerGen: 0, role: 'assistant', text: 'Sure.' });
    f.time.advance(15000);
    expect(f.states()).toEqual(['pending']);
    f.setPlaying(true);
    f.time.advance(20000);
    expect(f.states()).toEqual(['pending']);
    f.setPlaying(false);
    f.time.advance(20000);
    expect(f.states()).toEqual([]);
  } finally {
    f.playback.disconnected();
    f.close();
  }
});

test('a playback receipt ends the evidence wait, because playback decides its own end', () => {
  const f = evidence();
  try {
    f.message('first');
    f.playback.inject('pause');
    f.playback.receipt({
      clientGen: 0,
      providerGen: 0,
      playbackEpoch: 0,
      segment: 0,
      received: 100,
      rendered: 100,
      discarded: 0,
      missing: 0,
      concealed: 0,
      state: 'running',
      status: 'uncertain',
    } as never);
    f.time.advance(60000);
    expect(f.states()).toEqual(['pending']);
    expect(f.time.pending).toBe(0);
  } finally {
    f.playback.disconnected();
    f.close();
  }
});

test('an interruption or a disconnect ends the evidence wait without leaving a timer', () => {
  const f = evidence();
  try {
    f.message('first');
    f.playback.inject('pause');
    f.playback.interrupt('manual');
    f.message('second');
    f.playback.inject('pause');
    f.playback.disconnected();
    expect(f.time.pending).toBe(0);
  } finally {
    f.close();
  }
});
