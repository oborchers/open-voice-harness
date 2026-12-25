import { expect, test } from 'bun:test';
import { RelayLive } from '../fixtures/relay-live';
import { gptLiveCapabilities } from '@ovh/live';
import { effectiveConfig } from '@ovh/core';
import { encodeAudio, parseId } from '@ovh/core/contracts';
import type { AudioControl, AttentionSignal, Call, RemoteMcpTask } from '@ovh/core/contracts';
import { CallGuard } from '../../packages/server/src/ingress/call-guard';
import { harness } from './helpers';
import { fixture } from './relay-fixture';
import { virtualTime } from './time';

type Fixture = ReturnType<typeof fixture>;
type Browser = ReturnType<Fixture['client']>;

function control(f: Fixture, c: Browser, value: object) {
  const { clientGen, providerGen, playbackEpoch } = f.state();
  f.relay.receive(c.link, JSON.stringify({ clientGen, providerGen, playbackEpoch, ...value }));
}
function transcript(f: Fixture, role: 'user' | 'assistant' = 'user') {
  f.emit({ type: 'transcript', providerGen: f.state().providerGen, role, text: 'A new turn.' });
}

test('paused microphone and traffic stay quiet, and Continue resets only the idle deadline', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 4, maxCallSeconds: 9 } });
  const c = f.client();
  f.hello(c);
  control(f, c, { type: 'diagnostic', time: 0, microphoneState: 'paused' });
  for (let second = 0; second < 2; second++) {
    f.relay.receive(c.link, encodeAudio(f.pcm()));
    f.output();
    f.emit({ type: 'usage', providerGen: 1, reporting: 'cumulative', estimate: false });
    f.time.advance(1000);
  }
  expect(c.controls().at(-1)).toMatchObject({ reason: 'idle_warning' });
  expect(typeof c.controls().at(-1)?.message).toBe('string');
  control(f, c, { type: 'keep_call' } satisfies Partial<AudioControl>);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'idle_warning_cleared' });
  f.time.advance(3999);
  expect(f.relay.callActive).toBe(true);
  f.time.advance(1);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  const stale = f.client();
  f.hello(stale, { resumeToken: c.controls()[0]!.resumeToken });
  expect(stale.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  f.done();
});

function remoteCall(f: Fixture, state: RemoteMcpTask['state']): Call {
  const remoteTask: RemoteMcpTask = {
    server: 'fixture',
    endpoint: 'fixture-endpoint',
    account: 'fixture-account',
    tool: 'deferred_tool',
    createdAt: f.time.clock.now(),
    expiresAt: null,
    state,
  };
  const data = {
    scope: 'live:test',
    providerCallId: 'start-task',
    providerGen: 1,
    name: 'deferred_tool',
    input: {},
    remoteTask,
  };
  return {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: f.state().id,
    state: 'succeeded',
    data,
  };
}

test('a remote MCP task survives provider expiry while both call deadlines still apply', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 2, maxCallSeconds: 10 } });
  const c = f.client();
  f.hello(c);
  f.store.putRecord(remoteCall(f, 'working'));
  f.time.advance(5000);
  expect(f.relay.callActive).toBe(true);
  expect(c.controls().some(({ reason }) => reason === 'idle_warning')).toBe(false);
  f.emit({ type: 'closed', providerGen: 1, reason: 'expired' });
  f.time.advance(1500);
  expect(f.inputs).toHaveLength(2);
  f.store.putRecord(remoteCall(f, 'completed'));
  f.time.advance(2500);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  f.done();
});

test.each(['silent', 'speech', 'typed', 'assistant'] as const)(
  'only recent conversation activity permits automatic replacement after a break: %s',
  (mode) => {
    const f = fixture({ idle: { safetyCloseAfterSeconds: 10, reconnectActivitySeconds: 3 } });
    const c = f.client();
    f.hello(c);
    // Initial setup and connection telemetry have no bearing on the recovery decision.
    f.time.advance(5000);
    if (mode === 'speech') {
      transcript(f);
      f.time.advance(4000);
    }
    if (mode === 'typed') f.relay.typedActivity(true);
    if (mode === 'assistant') transcript(f, 'assistant');
    f.emit({ type: 'closed', providerGen: 1, reason: 'transport_closed' });
    f.time.advance(1500);
    expect(f.inputs).toHaveLength(mode === 'silent' ? 1 : 2);
    expect(f.relay.callActive).toBe(mode !== 'silent');
    if (mode === 'silent') expect(c.controls().at(-1)).toMatchObject({ reason: 'provider_ended' });
    f.done();
  },
);

test('the call deadline spans a provider renewal and a browser reconnect', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 0, maxCallSeconds: 8 } });
  const first = f.client();
  f.hello(first);
  f.time.advance(3000);
  transcript(f);
  f.emit({ type: 'closed', providerGen: 1, reason: 'transport_closed' });
  f.time.advance(2000);
  expect(f.inputs).toHaveLength(2);
  f.relay.detach(first.link);
  const c = f.client();
  f.hello(c, { resumeToken: first.controls()[0]!.resumeToken });
  f.time.advance(2999);
  expect(f.relay.callActive).toBe(true);
  f.time.advance(1);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'time_limit' });
  f.done();
});

test('hold late spoken delivery while paused and idle, then release on the next user turn', () => {
  let listener: Parameters<AttentionSignal['subscribe']>[0] = () => {};
  let count = 0;
  const f = fixture(
    { idle: { safetyCloseAfterSeconds: 3 }, recovery: { refreshIntervalSeconds: 1 } },
    {
      subscribe(next) {
        listener = next;
        return () => {};
      },
      ready: (priority) => listener(priority),
      snapshot: () => ({ count, summary: 'Late result available' }),
    },
    gptLiveCapabilities,
  );
  let busy = true;
  Object.defineProperty(f.live, 'immediateWork', { get: () => busy });
  const c = f.client();
  f.hello(c);
  control(f, c, { type: 'diagnostic', time: 0, microphoneState: 'paused' });
  f.time.advance(4000);
  busy = false;
  count = 1;
  listener('now');
  expect(f.injected).toEqual([]);
  control(f, c, { type: 'diagnostic', time: 4000, microphoneState: 'on' });
  f.time.advance(250);
  expect(f.injected).toEqual([]);
  transcript(f);
  f.time.advance(250);
  expect(f.injected.map(({ mode }) => mode)).toEqual(['silent', 'spoken']);
  f.done();
});

test.each([180, 301])('planned handover uses the five-minute default: %s seconds', (seconds) => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  transcript(f);
  const start = Date.parse(f.time.clock.now()) / 1000;
  f.emit({ type: 'ready', providerGen: 1, expiresAt: start + seconds + 1 });
  f.time.advance(seconds * 1000 + 1);
  expect(f.inputs).toHaveLength(seconds < 300 ? 2 : 1);
  f.done();
});

test.each([180, 301])(
  'a GoAway fallback uses the planned handover window at %i seconds',
  (seconds) => {
    const f = fixture();
    f.hello(f.client());
    transcript(f);
    f.time.advance(seconds * 1000);
    f.emit({ type: 'closed', providerGen: 1, reason: 'go_away' });
    f.time.advance(1500);
    expect(f.inputs).toHaveLength(seconds < 300 ? 2 : 1);
    f.done();
  },
);

test.each(['agent', 'mcp'] as const)('waiting for input gives no idle extension: %s', (kind) => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 2 } });
  const c = f.client();
  f.hello(c);
  if (kind === 'mcp') f.store.putRecord(remoteCall(f, 'input_required'));
  else {
    f.store.putRecord({
      id: parseId('task', 'task_00000000000000000000000001'),
      sessionId: f.state().id,
      conversationId: f.state().conversationId,
      state: 'waiting_input',
      data: { agent: 'worker', title: 'Needs input' },
    });
  }
  f.time.advance(2000);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  f.done();
});

test('an undated remote task extends a paused call by at most thirty minutes', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 4 } });
  const c = f.client();
  f.hello(c);
  control(f, c, { type: 'diagnostic', time: 0, microphoneState: 'paused' });
  f.store.putRecord(remoteCall(f, 'working'));
  f.time.advance(1802000);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'idle_warning' });
  f.time.advance(1999);
  expect(f.relay.callActive).toBe(true);
  f.time.advance(1);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  f.done();
});

test('model transcripts and completed turns cannot keep a paused call alive after work stops', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 4 } });
  const c = f.client();
  f.hello(c);
  control(f, c, { type: 'diagnostic', time: 0, microphoneState: 'paused' });
  f.store.putRecord(remoteCall(f, 'working'));
  f.time.advance(5000);
  f.store.putRecord(remoteCall(f, 'completed'));
  f.time.advance(2000);
  transcript(f, 'assistant');
  f.emit({
    type: 'outputTurn',
    providerGen: 1,
    responseId: 'automatic-speech',
    startPosition: 0,
    endPosition: 1,
    interrupted: false,
  });
  f.time.advance(2000);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  f.done();
});

test('a new call starts a fresh user idle window even when the previous call held attention', () => {
  const time = virtualTime();
  const { store, ids: identity } = harness(undefined, time.clock);
  const sessionId = store.resume('/test').id;
  const guard = new CallGuard(
    {
      profile: {
        ...effectiveConfig([], false).values.profile,
        idle: { safetyCloseAfterSeconds: 4 },
      },
      store,
      sessionId,
      scheduler: time.scheduler,
      live: new RelayLive(),
      token: () => identity.next('call'),
      backgroundWork: () => true,
    },
    { signal() {}, end() {} },
  );
  const link = { send: () => true, close() {} };
  guard.claim(link, false);
  guard.microphone('paused');
  time.advance(4000);
  expect(guard.holdAttention()).toBe(true);
  guard.close();
  time.advance(1000);
  guard.claim(link, false);
  guard.microphone('paused');
  time.advance(3999);
  expect(guard.holdAttention()).toBe(false);
  time.advance(1);
  expect(guard.holdAttention()).toBe(true);
  guard.close();
  store.close();
});

test('the maximum timer rechecks wall time before ending the call', () => {
  const time = virtualTime();
  let wall = Date.parse(time.clock.now());
  const { store } = harness(undefined, { now: () => new Date(wall).toISOString() });
  const ended: string[] = [];
  const guard = new CallGuard(
    {
      profile: {
        ...effectiveConfig([], false).values.profile,
        idle: { safetyCloseAfterSeconds: 0, maxCallSeconds: 5 },
      },
      store,
      sessionId: store.resume('/test').id,
      scheduler: time.scheduler,
      live: new RelayLive(),
      token: () => 'call-control-fixture',
    },
    {
      signal() {},
      end(reason) {
        ended.push(reason);
      },
    },
  );
  guard.claim({ send: () => true, close() {} }, false);
  wall += 2000;
  time.advance(5000);
  expect(ended).toEqual([]);
  wall += 60000;
  time.advance(3000);
  expect(ended).toEqual(['time_limit']);
  guard.close();
  store.close();
});

test('the sound control reaches playback evidence, and a new call starts with sound on', () => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  const since = f.store.voice.now();
  const silenced = () => f.store.voice.silencedSince(f.state().id, since);
  expect(silenced()).toBe(false);
  control(f, c, { type: 'sound', off: true });
  expect(silenced()).toBe(true);
  expect(f.store.events(0).some((event) => event.type === 'playback.sound')).toBe(true);
  f.time.advance(10);
  control(f, c, { type: 'sound', off: false });
  expect(silenced()).toBe(true);
  f.time.advance(1);
  expect(f.store.voice.silencedSince(f.state().id, f.store.voice.now())).toBe(false);
  control(f, c, { type: 'sound', off: true });
  expect(silenced()).toBe(true);
  // Any new connection of the client starts with sound on, until the client says otherwise.
  const again = f.client();
  f.hello(again, { resumeToken: c.controls()[0]!.resumeToken });
  expect(silenced()).toBe(false);
  // A second tab that takes the call over without a token starts with sound on as well.
  control(f, again, { type: 'sound', off: true });
  expect(silenced()).toBe(true);
  f.hello(f.client());
  expect(silenced()).toBe(false);
  f.done();
});
