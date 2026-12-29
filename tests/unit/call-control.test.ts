import { expect, test } from 'bun:test';
import { registerAgentTools } from '@ovh/agents';
import type {
  AttentionSignal,
  JsonValue,
  ToolExecutionContext,
  ToolRegistration,
} from '@ovh/core/contracts';
import { PendingHangUp } from '../../packages/server/src/ingress/hang-up';
import { fixture } from './relay-fixture';

function call(attention?: AttentionSignal) {
  const f = fixture({}, attention);
  const browser = f.client();
  f.hello(browser);
  const playing = (active: boolean) =>
    f.relay.receive(
      browser.link,
      JSON.stringify({
        type: 'media_output',
        clientGen: f.state().clientGen,
        providerGen: f.state().providerGen,
        playbackEpoch: f.state().playbackEpoch,
        playing: active,
        time: 0,
      }),
    );
  const ended = () => browser.controls().some(({ reason }) => reason === 'call_ended');
  return { ...f, browser, playing, ended };
}

type Handler = Parameters<ToolRegistration['register']>[1];

function agentTools(ports: Partial<Parameters<typeof registerAgentTools>[0]>) {
  const handlers = new Map<string, Handler>();
  const registry: ToolRegistration = {
    register: (tool, handler) => void handlers.set(tool.name, handler),
  };
  registerAgentTools({
    registry,
    agents: { names: () => [] },
    ...ports,
  } as unknown as Parameters<typeof registerAgentTools>[0]);
  return (name: string, input: JsonValue, context: ToolExecutionContext = {}) =>
    handlers.get(name)!(input, new AbortController().signal, context);
}

test('only the call tool of a spoken turn lets the last words play before a hang-up', async () => {
  const requests: [string, boolean][] = [];
  const run = agentTools({
    controlCall: (action, spoken) => requests.push([action, spoken]) > 1,
  });
  expect(await run('call_control', { action: 'hang_up' }, { voiceCallId: 'call' })).toEqual({
    accepted: false,
  });
  expect(await run('call_control', { action: 'hang_up' })).toEqual({ accepted: true });
  expect(requests).toEqual([
    ['hang_up', true],
    ['hang_up', false],
  ]);
});

test('a task cannot choose a folder, and deferring without an ID defers every open message', async () => {
  const deferred: (string | null)[] = [];
  const run = agentTools({
    workingFolder: () => ({ status: 'unavailable' }) as never,
    backchannel: {
      defer: (id) => ({ deferred: deferred.push(id) }),
      resume: () => ({ scheduled: 0 }),
    },
  });
  const task = { taskId: `task_${'1'.repeat(26)}` as never };
  for (const [name, input] of [
    ['agent_working_folder', { agent: 'worker' }],
    ['agent_submit', { agent: 'worker', working_folder: '/test' }],
  ] as const)
    expect(() => run(name, input, task)).toThrow('requires the user conversation');
  expect(await run('message_defer', { msg_id: null })).toEqual({ deferred: 1 });
  expect(deferred).toEqual([null]);
});

test('call keys go to the attached browser and report whether it took them', () => {
  const f = fixture();
  expect(f.relay.controlCall('microphone_off')).toBe(false);
  expect(f.relay.controlCall('hang_up')).toBe(false);
  const browser = f.client();
  f.hello(browser);
  for (const action of ['microphone_off', 'sound_off', 'sound_on'] as const) {
    expect(f.relay.controlCall(action)).toBe(true);
    expect(browser.controls().at(-1)).toEqual({ type: 'key', action } as never);
  }
  browser.blocked = true;
  expect(f.relay.controlCall('sound_off')).toBe(false);
  expect(f.relay.controlCall('sound_off')).toBe(false);
  f.done();
});

test('the task updates switch needs a running call and reaches no browser', () => {
  const f = fixture();
  expect(f.relay.controlCall('task_updates_off')).toBe(false);
  const browser = f.client();
  f.hello(browser);
  const before = browser.sent.length;
  for (const action of ['task_updates_off', 'task_updates_on'] as const) {
    expect(f.relay.controlCall(action)).toBe(true);
    expect(f.relay.modelControlCall(action, true)).toBe(true);
  }
  expect(browser.sent).toHaveLength(before);
  // Without a browser the call still runs, and the switch needs none.
  f.relay.detach(browser.link);
  expect(f.relay.controlCall('task_updates_off')).toBe(true);
  f.relay.controlCall('hang_up');
  expect(f.relay.modelControlCall('task_updates_on', true)).toBe(false);
  f.done();
});

test('the task updates switch leaves what the model knows about its keys', async () => {
  const f = call();
  f.relay.modelControlCall('sound_off', true);
  f.relay.modelControlCall('task_updates_off', true);
  f.relay.modelControlCall('task_updates_on', true);
  f.injected.length = 0;
  const report = (off: boolean) =>
    f.relay.receive(f.browser.link, JSON.stringify({ type: 'sound', off, ...f.generations() }));
  report(true);
  report(false);
  await Promise.resolve();
  // The model is still told that the sound it turned off is on again.
  expect(JSON.stringify(f.injected)).toContain('Your voice is on again');
  f.done();
});

test('a spoken hang-up waits for the tool result and for the device to finish playing', () => {
  const f = call();
  f.playing(true);
  expect(f.relay.controlCall('hang_up', true)).toBe(true);
  f.time.advance(5000);
  expect(f.ended()).toBe(false);
  f.relay.toolResultDelivered();
  f.time.advance(5000);
  expect(f.ended()).toBe(false);
  f.playing(false);
  f.time.advance(500);
  // A further sentence of the model starts the quiet time again.
  f.playing(true);
  f.time.advance(1000);
  f.playing(false);
  f.time.advance(500);
  expect(f.ended()).toBe(false);
  f.time.advance(1000);
  expect(f.ended()).toBe(true);
  expect(f.relay.callActive).toBe(false);
  f.done();
});

test('an immediate hang-up ends the call at once and replaces a spoken one', () => {
  const f = call();
  expect(f.relay.controlCall('hang_up', true)).toBe(true);
  expect(f.relay.controlCall('hang_up')).toBe(true);
  expect(f.ended()).toBe(true);
  expect(f.relay.controlCall('hang_up')).toBe(false);
  f.done();
});

test('a waiting notice is not spoken before a requested hang-up', () => {
  const taken: string[] = [];
  let notify!: Parameters<AttentionSignal['subscribe']>[0];
  const attention: AttentionSignal = {
    ready: () => {},
    snapshot: () => ({ count: 0, summary: '{}' }),
    subscribe: (listener) => {
      notify = listener;
      return () => {};
    },
    take: (priority) => {
      taken.push(priority);
      return undefined;
    },
  };
  const f = call(attention);
  f.relay.controlCall('hang_up', true);
  taken.length = 0;
  notify('now');
  notify('pause');
  f.time.advance(2000);
  expect(taken).toEqual([]);
  f.done();
});

test('losing the browser ends a requested hang-up, and a later call stays up', () => {
  const f = call();
  f.relay.controlCall('hang_up', true);
  f.relay.detach(f.browser.link);
  expect(f.relay.callActive).toBe(false);
  const returning = f.client();
  f.hello(returning, { resumeToken: 'resume-1' });
  expect(returning.controls().at(-1)?.reason).toBe('call_ended');
  const next = f.client();
  f.hello(next, { newStart: true });
  f.time.advance(10_000);
  expect(f.relay.callActive).toBe(true);
  expect(next.controls().some(({ reason }) => reason === 'call_ended')).toBe(false);
  f.done();
});

test('a browser that is already gone lets the hang-up end the call', () => {
  const f = call();
  f.relay.detach(f.browser.link);
  expect(f.relay.controlCall('microphone_off')).toBe(false);
  expect(f.relay.controlCall('hang_up', true)).toBe(true);
  f.time.advance(250);
  expect(f.relay.callActive).toBe(false);
  f.done();
});

test('losing the provider ends a requested hang-up', () => {
  const f = call();
  // The caller just spoke, so the lost provider session would be replaced.
  f.emit({ type: 'transcript', providerGen: f.state().providerGen, role: 'user', text: 'Hang up' });
  f.relay.controlCall('hang_up', true);
  // A lost transport would otherwise be replaced by a new provider session.
  f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'transport_closed' });
  f.time.advance(250);
  expect(f.ended()).toBe(true);
  f.time.advance(60_000);
  expect(f.inputs).toHaveLength(1);
  expect(f.relay.callActive).toBe(false);
  f.done();
});

test('a connection lost between two looks still ends a requested hang-up', () => {
  const f = call();
  f.playing(true);
  f.relay.controlCall('hang_up', true);
  f.relay.toolResultDelivered();
  f.emit({ type: 'rtc.disconnected', providerGen: f.state().providerGen });
  f.emit({ type: 'ready', providerGen: f.state().providerGen });
  f.time.advance(250);
  expect(f.relay.callActive).toBe(false);
  f.done();
});

test('a hang-up is due only when the connection is gone or the result was followed by quiet', () => {
  let now = 0;
  const hangUp = new PendingHangUp(() => now);
  const quiet = { connected: true, playing: false };
  hangUp.lost();
  hangUp.delivered();
  expect(hangUp.requested).toBe(false);
  expect(hangUp.due(quiet)).toBe(false);
  hangUp.request();
  now = 9000;
  expect(hangUp.due(quiet)).toBe(false);
  expect(hangUp.due({ ...quiet, connected: false })).toBe(true);
  hangUp.delivered();
  now = 9500;
  expect(hangUp.due({ ...quiet, playing: true })).toBe(false);
  now = 9750;
  // The first silent look starts the quiet time again.
  expect(hangUp.due(quiet)).toBe(false);
  now = 10_749;
  expect(hangUp.due(quiet)).toBe(false);
  now = 10_750;
  expect(hangUp.due(quiet)).toBe(true);
  hangUp.clear();
  expect(hangUp.requested).toBe(false);
});
