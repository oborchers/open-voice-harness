import { expect, test } from 'bun:test';
import { gptLiveCapabilities } from '@ovh/live';
import { encodeAudio, parseId } from '@ovh/core/contracts';
import type { AudioControl, AttentionSignal, Call, RemoteMcpTask } from '@ovh/core/contracts';
import { fixture } from './relay-fixture';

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

test('a remote MCP task survives provider expiry while both call deadlines still apply', () => {
  const f = fixture({ idle: { safetyCloseAfterSeconds: 2, maxCallSeconds: 10 } });
  const c = f.client();
  f.hello(c);
  const remoteTask: RemoteMcpTask = {
    server: 'fixture',
    endpoint: 'fixture-endpoint',
    account: 'fixture-account',
    tool: 'deferred_tool',
    createdAt: f.time.clock.now(),
    state: 'working',
  };
  const data = {
    scope: 'live:test',
    providerCallId: 'start-task',
    providerGen: 1,
    name: 'deferred_tool',
    input: {},
    remoteTask,
  };
  const call: Call = {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: f.state().id,
    state: 'succeeded',
    data,
  };
  f.store.putRecord(call);
  f.time.advance(5000);
  expect(f.relay.callActive).toBe(true);
  expect(c.controls().some(({ reason }) => reason === 'idle_warning')).toBe(false);
  f.emit({ type: 'closed', providerGen: 1, reason: 'expired' });
  f.time.advance(1500);
  expect(f.inputs).toHaveLength(2);
  f.store.putRecord({
    ...call,
    data: { ...data, remoteTask: { ...remoteTask, state: 'completed' } },
  });
  f.time.advance(2500);
  expect(c.controls().at(-1)).toMatchObject({ reason: 'silence_timeout' });
  f.done();
});

test.each(['silent', 'speech', 'typed', 'assistant'] as const)(
  'only recent conversation activity permits automatic replacement after a break: %s',
  (mode) => {
    const f = fixture({ idle: { safetyCloseAfterSeconds: 0, reconnectActivitySeconds: 3 } });
    const c = f.client();
    f.hello(c);
    // Initial setup and connection telemetry have no bearing on the recovery decision.
    f.time.advance(5000);
    if (mode === 'speech') transcript(f);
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

test.each([180, 301])('the default reconnect window covers five minutes: %s seconds', (seconds) => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  transcript(f);
  f.time.advance(seconds * 1000);
  f.emit({ type: 'closed', providerGen: 1, reason: 'transport_closed' });
  f.time.advance(2000);
  expect(f.inputs).toHaveLength(seconds < 300 ? 2 : 1);
  f.done();
});
