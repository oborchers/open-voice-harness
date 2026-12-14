import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import { gptLiveCapabilities } from '@ovh/live';
import { encodeAudio, parseId } from '@ovh/core/contracts';
import type { LiveConnect } from '@ovh/core/contracts';
import type { AttentionSignal } from '@ovh/core/contracts';
import { fixture } from './relay.test';
import { Responses } from '../../packages/live/src/responses';
import { startup } from '../../packages/live/src/protocol';

function attention() {
  const listeners = new Set<Parameters<AttentionSignal['subscribe']>[0]>();
  let count = 0;
  return {
    ready(priority: 'now' | 'pause' | 'silent') {
      count++;
      listeners.forEach((listener) => listener(priority));
    },
    snapshot: () => ({ count, summary: 'Agent finished, result available.' }),
    subscribe(listener: Parameters<AttentionSignal['subscribe']>[0]) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get listeners() {
      return listeners.size;
    },
  };
}
const profile = {
  strings: {
    attention: 'Summarize {count} updates.',
    history_boundary: 'Wait for new user input or a back-channel message.',
  },
  idle: { policy: 'auto', closeAfterSeconds: 2, awayAfterSeconds: 1, wakeMinSeconds: 1 },
  recovery: { renewalMinSeconds: 1 },
};
function idleFixture(signal?: AttentionSignal) {
  return fixture(profile, signal, gptLiveCapabilities);
}
function power(
  f: ReturnType<typeof idleFixture>,
  c: ReturnType<ReturnType<typeof idleFixture>['client']>,
) {
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'power',
      state: 'wake',
      clientGen: f.state().clientGen,
      providerGen: f.state().providerGen,
      playbackEpoch: f.state().playbackEpoch,
    }),
  );
}
test('idle closes only the provider, speech wakes within the original cumulative budget', () => {
  const f = fixture({ ...profile, maxSessionSeconds: 3 }, undefined, gptLiveCapabilities);
  const c = f.client();
  f.store.transcript(f.state().id, {
    role: 'user',
    origin: 'voice',
    hearing: 'uncertain',
    text: 'Old question',
  });
  f.hello(c);
  f.time.advance(2000);
  expect(f.live.accepts(1)).toBe(false);
  expect(c.closes).toBe(0);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'power', power: 'closed' });
  power(f, c);
  expect(f.inputs).toHaveLength(2);
  expect(f.inputs[1]!.stateBrief).toBeDefined();
  expect(f.inputs[1]!.historyBoundary).toBe(profileText(profile.strings.history_boundary));
  const wire = startup(f.inputs[1]!) as {
    session: { input: { role: string; content: { text: string }[] }[] };
  };
  expect(wire.session.input.at(-1)).toMatchObject({
    role: 'developer',
    content: [{ text: profile.strings.history_boundary }],
  });
  expect(c.controls().some((event) => (event as { power?: string }).power === 'waking')).toBe(true);
  f.time.advance(1000);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'limit' });
  expect(c.closes).toBe(1);
  f.done();
});
test('wake queues onset once before live PCM, fences stale clients and measures overflow', () => {
  const f = idleFixture();
  const c = f.client();
  f.hello(c);
  f.time.advance(2000);
  const connect = f.live.connect.bind(f.live);
  let opening!: LiveConnect;
  f.live.connect = (input) => {
    opening = input;
  };
  power(f, c);
  power(f, c);
  const onset = f.pcm();
  onset.samples = new Int16Array([1111, 2222]);
  onset.header.providerGen = 1;
  onset.header.playbackEpoch = 1;
  f.relay.receive(c.link, encodeAudio(onset));
  const next = f.pcm(2);
  next.samples = new Int16Array([3333, 4444]);
  f.relay.receive(c.link, encodeAudio(next));
  // Binary packet size is bounded by the protocol; use many valid packets instead.
  for (let i = 0; i < 260; i++) {
    const packet = f.pcm();
    packet.samples = new Int16Array(480);
    packet.header.samples = 480;
    f.relay.receive(c.link, encodeAudio(packet));
  }
  expect(f.live.audio).toEqual([]);
  expect(f.store.events(0).some((event) => event.type === 'wake.input_overflow')).toBe(true);
  connect(opening);
  expect(f.live.audio.slice(0, 2).map((packet) => [...packet.samples])).toEqual([
    [1111, 2222],
    [3333, 4444],
  ]);
  const late = { ...onset, samples: new Int16Array([5555, 6666]) };
  f.relay.receive(c.link, encodeAudio(late));
  expect([...f.live.audio.at(-1)!.samples]).toEqual([5555, 6666]);
  const tail = f.pcm(4);
  f.relay.receive(c.link, encodeAudio(tail));
  expect(f.live.audio.at(-1)).toEqual(tail);
  f.relay.receive(c.link, encodeAudio(late));
  expect(f.live.audio.at(-1)).toEqual(tail);
  expect(f.store.events(0).filter((event) => event.type === 'wake.ready')).toHaveLength(1);
  f.output();
  // A non-silent first output records the software latency, without claiming acoustic timing.
  f.emit({
    type: 'audio',
    providerGen: opening.providerGen,
    segment: 1,
    position: 0,
    audio: '6APoAw==',
    attribution: 'unknown',
  });
  expect(f.store.events(0).filter((event) => event.type === 'wake.first_output')).toHaveLength(1);
  expect(JSON.stringify(f.store.events(0))).not.toContain('1111');
  f.done();
});
test('speech, output and immediate work prevent idle, settled detached provider closes earlier than grace', () => {
  const f = idleFixture();
  const c = f.client();
  f.hello(c);
  const activity = (speaking: boolean) =>
    f.relay.receive(
      c.link,
      JSON.stringify({
        type: 'activity',
        clientGen: f.state().clientGen,
        providerGen: f.state().providerGen,
        playbackEpoch: f.state().playbackEpoch,
        time: 0,
        probability: 1,
        speaking,
      }),
    );
  activity(true);
  f.time.advance(4000);
  expect(f.live.accepts(1)).toBe(true);
  activity(false);
  f.time.advance(1000);
  f.emit({
    type: 'audio',
    providerGen: 1,
    segment: 1,
    position: 0,
    audio: '6APoAw==',
    attribution: 'unknown',
  });
  f.time.advance(1000);
  expect(f.live.accepts(1)).toBe(true);
  Object.defineProperty(f.live, 'immediateWork', { value: true, configurable: true });
  f.time.advance(4000);
  expect(f.live.accepts(1)).toBe(true);
  Object.defineProperty(f.live, 'immediateWork', { value: false });
  const call = {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: f.state().id,
    state: 'running' as const,
    data: {},
  };
  f.store.putRecord(call);
  f.time.advance(4000);
  expect(f.live.accepts(1)).toBe(true);
  f.store.putRecord({ ...call, state: 'succeeded' });
  f.relay.detach(c.link);
  f.time.advance(1000);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
});
test('spoken attention wakes and injects state, silent waits, pause waits for user silence', () => {
  for (const priority of ['now', 'pause'] as const) {
    const signal = attention();
    const f = idleFixture(signal);
    const c = f.client();
    f.hello(c);
    f.time.advance(2000);
    signal.ready('silent');
    expect(f.inputs).toHaveLength(1);
    signal.ready(priority);
    expect(f.inputs).toHaveLength(2);
    expect(
      f.injected.some(
        (item) => item.mode === 'silent' && JSON.stringify(item.text).includes('Agent finished'),
      ),
    ).toBe(true);
    expect(f.injected.some((item) => item.mode === 'spoken')).toBe(true);
    f.done();
    expect(signal.listeners).toBe(0);
  }
  const signal = attention();
  const f = idleFixture(signal);
  const c = f.client();
  f.hello(c);
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'activity',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      time: 0,
      probability: 1,
      speaking: true,
    }),
  );
  signal.ready('pause');
  f.time.advance(1000);
  expect(f.injected).toEqual([]);
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'activity',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      time: 0,
      probability: 0,
      speaking: false,
    }),
  );
  f.time.advance(500);
  expect(f.injected.some((item) => item.mode === 'spoken')).toBe(true);
  signal.ready('silent');
  power(f, c); // duplicate wake while active has no effect
  f.done();
});
test('speech-only standby leaves attention queued and reports unsupported message wake', () => {
  const signal = attention();
  const caps = {
    ...gptLiveCapabilities,
    idleCapabilities: {
      ...gptLiveCapabilities.idleCapabilities!,
      standby: 'supported' as const,
      speechWake: 'supported' as const,
      reopen: 'unsupported' as const,
    },
  };
  const f = fixture({}, signal, caps);
  const c = f.client();
  f.hello(c);
  f.emit({ type: 'paused', providerGen: 1, observation: 'observed' });
  expect(f.store.events(0).some((event) => event.type === 'idle.standby')).toBe(true);
  signal.ready('pause');
  f.time.advance(500);
  expect(f.inputs).toHaveLength(1);
  expect(f.injected).toEqual([]);
  expect(c.controls().at(-1)).toMatchObject({ power: 'message_wake_unsupported' });
  expect(signal.snapshot().count).toBe(1);
  f.time.advance(1000);
  expect(
    c
      .controls()
      .filter((event) => (event as { power?: string }).power === 'message_wake_unsupported'),
  ).toHaveLength(1);
  power(f, c);
  expect(f.inputs).toHaveLength(1);
  f.emit({ type: 'resumed', providerGen: 1, observation: 'observed' });
  f.time.advance(500);
  expect(f.injected.length).toBeGreaterThan(0);
  f.done();
});

test('supported standby waits for observation and message wake chooses declared injection or reopen', () => {
  for (const messageWake of ['supported', 'unverified'] as const) {
    const signal = attention();
    const f = fixture(
      {
        strings: { attention: 'Updates {count}' },
        idle: { policy: 'auto', closeAfterSeconds: 60, wakeMinSeconds: 1 },
      },
      signal,
      {
        ...gptLiveCapabilities,
        idleCapabilities: {
          ...gptLiveCapabilities.idleCapabilities!,
          standby: 'supported',
          speechWake: 'supported',
          messageWake,
        },
      },
    );
    let requests = 0;
    Object.defineProperty(f.live, 'power', {
      value: (state: string) => {
        expect(state).toBe('standby');
        requests++;
        return true;
      },
    });
    const c = f.client();
    f.hello(c);
    f.time.advance(5500);
    expect(requests).toBe(1);
    expect(c.controls().some((event) => (event as { power?: string }).power === 'standby')).toBe(
      false,
    );
    f.emit({ type: 'paused', providerGen: 1, observation: 'observed' });
    signal.ready('now');
    expect(f.inputs).toHaveLength(messageWake === 'supported' ? 1 : 2);
    expect(f.injected.some((item) => item.mode === 'spoken')).toBe(true);
    f.done();
  }
});
test('return after early idle closure resets local policy, and delayed wake can be finished without timer leaks', () => {
  const f = idleFixture();
  const a = f.client();
  f.hello(a);
  f.relay.detach(a.link);
  expect(f.store.events(0).some((event) => event.type === 'idle.away')).toBe(true);
  f.time.advance(1000);
  expect(f.live.accepts(1)).toBe(false);
  const b = f.client();
  f.hello(b);
  f.time.advance(2000);
  expect(f.live.accepts(2)).toBe(false);
  f.live.connect = () => {};
  power(f, b);
  const wrong = f.pcm();
  wrong.header.clientGen--;
  f.relay.receive(b.link, encodeAudio(wrong));
  f.done();
});

test('pause attention waits for rendered queue drain rather than an output packet gap', () => {
  const signal = attention();
  const f = idleFixture(signal);
  const c = f.client();
  f.hello(c);
  f.emit({
    type: 'audio',
    providerGen: 1,
    segment: 0,
    position: 0,
    audio: '6APoAw==',
    attribution: 'unknown',
  });
  signal.ready('pause');
  f.time.advance(3000);
  expect(f.injected).toEqual([]);
  expect(f.live.accepts(1)).toBe(true);
  const queue = (queueSamples: number, playbackEpoch = 1) =>
    f.relay.receive(
      c.link,
      JSON.stringify({
        type: 'diagnostic',
        clientGen: 1,
        providerGen: 1,
        time: 0,
        queueSamples,
        playbackEpoch,
      }),
    );
  queue(480);
  f.time.advance(500);
  expect(f.injected).toEqual([]);
  queue(0, 0);
  f.time.advance(500);
  expect(f.injected).toEqual([]);
  queue(0);
  f.time.advance(500);
  expect(f.injected.some((item) => item.mode === 'spoken')).toBe(true);
  f.done();
});

test('fresh relay restores pending attention from durable state without a new readiness event', () => {
  const signal = attention();
  signal.ready('pause');
  const f = idleFixture(signal);
  const c = f.client();
  f.store.transcript(f.state().id, {
    role: 'user',
    origin: 'voice',
    hearing: 'uncertain',
    text: 'Old unanswered question',
  });
  f.hello(c);
  expect(f.inputs[0]!.historyBoundary).toBe(profileText(profile.strings.history_boundary));
  expect(f.injected.some((item) => item.mode === 'spoken')).toBe(true);
  expect(f.injected.some((item) => JSON.stringify(item.text).includes('Agent finished'))).toBe(
    true,
  );
  f.done();
});
test('detaching during speech clears the idle speech guard', () => {
  const f = idleFixture();
  const c = f.client();
  f.hello(c);
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'activity',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      speaking: true,
      probability: 1,
      time: 0,
    }),
  );
  f.relay.detach(c.link);
  f.time.advance(1000);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
});
test('legitimate idle wakes have a separate hourly limit and do not consume failure renewals', () => {
  const f = fixture(
    {
      ...profile,
      idle: { ...profile.idle, maxWakesPerHour: 3 },
      recovery: { renewalMinSeconds: 1, maxRenewals: 0 },
    },
    undefined,
    gptLiveCapabilities,
  );
  const c = f.client();
  f.hello(c);
  for (let i = 0; i < 3; i++) {
    f.time.advance(2000);
    power(f, c);
    expect(c.closes).toBe(0);
  }
  expect(f.inputs).toHaveLength(4);
  f.time.advance(2000);
  power(f, c);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'wake_limit' });
  expect(c.closes).toBe(1);
  f.done();
});
test('attention wake debounce retains a pending announcement until the configured interval', () => {
  const signal = attention();
  const f = fixture(
    { ...profile, idle: { ...profile.idle, wakeMinSeconds: 5 } },
    signal,
    gptLiveCapabilities,
  );
  const c = f.client();
  f.hello(c);
  f.time.advance(2000);
  signal.ready('now');
  expect(f.inputs).toHaveLength(1);
  f.time.advance(2750);
  expect(f.inputs).toHaveLength(1);
  f.time.advance(250);
  expect(f.inputs).toHaveLength(2);
  expect(f.injected.some((item) => item.mode === 'spoken')).toBe(true);
  f.done();
});

test('provider close requests retain user, policy, limit and shutdown causes; microphone observations persist', () => {
  for (const reason of ['user_ended', 'idle_policy', 'time_limit', 'shutdown'] as const) {
    const f = fixture(
      { ...profile, maxSessionSeconds: reason === 'time_limit' ? 1 : 300 },
      undefined,
      gptLiveCapabilities,
    );
    const c = f.client();
    f.hello(c);
    const session = f.state();
    f.relay.receive(
      c.link,
      JSON.stringify({
        type: 'diagnostic',
        clientGen: session.clientGen,
        providerGen: session.providerGen,
        playbackEpoch: session.playbackEpoch,
        time: 1,
        microphoneState: 'paused',
        microphoneReason: 'context_suspended',
      }),
    );
    expect(f.store.events(0).find((e) => e.type === 'microphone.state')?.data).toEqual({
      state: 'paused',
      reason: 'context_suspended',
    });
    f.relay.receive(
      c.link,
      JSON.stringify({
        type: 'webrtc_stats',
        clientGen: session.clientGen,
        providerGen: session.providerGen,
        playbackEpoch: session.playbackEpoch,
        time: 1,
        rttMs: 40,
        jitterBufferMs: 30,
        concealmentRatio: 0.01,
        firstAudioMs: 400,
      }),
    );
    expect(f.store.events(0).some((e) => e.type === 'playback.webrtc_stats')).toBe(true);
    if (reason === 'user_ended') f.relay.receive(c.link, JSON.stringify({ type: 'finish' }));
    else if (reason === 'shutdown') f.relay.close();
    else f.time.advance(reason === 'time_limit' ? 1000 : 2250);
    expect(
      f.store
        .events(0)
        .filter((e) => e.type === 'provider.close_requested')
        .map((e) => e.data),
    ).toContainEqual({ reason });
    f.done();
  }
});

test('probe PCM needs explicit speech activity to prevent idle closure while input is playing', () => {
  for (const reportActivity of [false, true]) {
    const f = idleFixture();
    const c = f.client();
    f.hello(c);
    if (reportActivity)
      f.relay.receive(
        c.link,
        JSON.stringify({
          type: 'activity',
          clientGen: f.state().clientGen,
          providerGen: f.state().providerGen,
          playbackEpoch: f.state().playbackEpoch,
          time: 0,
          probability: 1,
          speaking: true,
        }),
      );
    for (let frame = 0; frame < 6; frame++) {
      f.relay.receive(c.link, encodeAudio(f.pcm(frame * 2)));
      f.time.advance(500);
    }
    expect(f.live.accepts(1)).toBe(reportActivity);
    f.done();
  }
});

test('default stays active during short pauses and warns before the ten-minute hangup', () => {
  const f = fixture({}, undefined, gptLiveCapabilities);
  const c = f.client();
  f.hello(c);
  f.time.advance(30000);
  expect(f.live.accepts(1)).toBe(true);
  expect(c.controls().some((event) => event.reason === 'power')).toBe(false);
  f.time.advance(540000);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'idle_warning' });
  f.time.advance(30000);
  expect(c.closes).toBe(1);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
});

test('active safety limit is configurable and waits for a full quiet interval after provider work', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 2 } }, undefined, gptLiveCapabilities);
  const c = f.client();
  let busy = true;
  Object.defineProperty(f.live, 'immediateWork', { get: () => busy });
  f.hello(c);
  f.time.advance(5000);
  expect(c.closes).toBe(0);
  busy = false;
  f.time.advance(1999);
  expect(c.closes).toBe(0);
  f.time.advance(1);
  expect(c.closes).toBe(1);
  f.done();
});

test('auto holds standby and closure during hosted tools and the remaining open response', () => {
  const caps = {
    ...gptLiveCapabilities,
    idleCapabilities: {
      ...gptLiveCapabilities.idleCapabilities!,
      standby: 'supported' as const,
      speechWake: 'supported' as const,
    },
  };
  const f = fixture(
    { idle: { policy: 'auto', standbyAfterSeconds: 1, closeAfterSeconds: 2 } },
    undefined,
    caps,
  );
  const responses = new Responses(
    'fixture',
    () => {},
    () => true,
  );
  Object.defineProperty(f.live, 'immediateWork', { get: () => responses.pending });
  let pauses = 0;
  Object.defineProperty(f.live, 'power', {
    value: () => {
      pauses++;
      return true;
    },
  });
  const c = f.client();
  f.hello(c);
  responses.event({ type: 'response.created', response: { id: 'r' } }, 'd');
  responses.event(
    {
      type: 'response.output_item.added',
      response_id: 'r',
      item: { id: 'search', type: 'web_search_call' },
    },
    'd',
  );
  f.time.advance(30000);
  expect(pauses).toBe(0);
  expect(f.live.accepts(1)).toBe(true);
  // An autonomous provider pause cannot cause local closure or recreation while work is pending.
  f.emit({ type: 'paused', providerGen: 1, observation: 'observed' });
  responses.event(
    {
      type: 'response.output_item.done',
      response_id: 'r',
      item: { id: 'search', type: 'web_search_call' },
    },
    'd',
  );
  f.time.advance(30000);
  expect(f.live.accepts(1)).toBe(true);
  expect(f.inputs).toHaveLength(1);
  responses.event({ type: 'response.completed', response: { id: 'r' } }, 'd');
  f.time.advance(2000);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
});

test('the per-call cap ends even with provider work pending and can be disabled', () => {
  const f = fixture({}, undefined, gptLiveCapabilities);
  const c = f.client();
  Object.defineProperty(f.live, 'immediateWork', { value: true });
  f.hello(c);
  for (let minute = 0; minute < 119; minute++) f.time.advance(60000);
  f.time.advance(59999);
  expect(c.closes).toBe(0);
  f.time.advance(1);
  expect(c.closes).toBe(1);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'time_limit' });
  f.done();

  const unlimited = fixture({ idle: { maxCallSeconds: 0, safetyCloseAfterSeconds: 0 } });
  const next = unlimited.client();
  unlimited.hello(next);
  for (let minute = 0; minute < 121; minute++) unlimited.time.advance(60000);
  expect(unlimited.relay.callActive).toBe(true);
  unlimited.done();
});

test('the call stays open for delegated work while auto may close the provider', () => {
  for (const policy of ['active', 'auto']) {
    const signal = attention();
    const f = fixture(
      { idle: { policy, closeAfterSeconds: 2, safetyCloseAfterSeconds: 600 } },
      signal,
      gptLiveCapabilities,
    );
    const c = f.client();
    f.hello(c);
    const task = {
      id: parseId('task', 'task_00000000000000000000000001'),
      sessionId: f.state().id,
      conversationId: f.state().conversationId,
      data: { agent: 'worker', title: 'Pending work' },
    };
    for (const state of ['accepted', 'running', 'waiting_input'] as const) {
      f.store.putRecord({ ...task, state });
      f.time.advance(601000);
      if (policy === 'active') expect(c.closes).toBe(0);
      else expect(f.live.accepts(1)).toBe(false);
    }
    if (policy === 'active') {
      signal.ready('pause');
      expect(f.injected.some((entry) => entry.mode === 'spoken')).toBe(true);
      f.store.putRecord({
        ...task,
        state: 'completed',
        data: { ...task.data, finishedAt: f.time.clock.now() },
      });
      signal.ready('pause');
      f.time.advance(500);
      expect(f.injected.filter((entry) => entry.mode === 'spoken')).toHaveLength(2);
      f.time.advance(600000);
      expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
    }
    f.done();
  }
});
