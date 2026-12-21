import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { Call, RemoteMcpTask, SessionId, Task } from '@ovh/core/contracts';
import { delegationHangMs } from '../../packages/server/src/ingress/work-signal';
import { fixture } from './relay-fixture';

type Fixture = ReturnType<typeof fixture>;

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
function connected(f: Fixture = fixture()) {
  const browser = f.client();
  f.hello(browser);
  const signals = () =>
    browser
      .controls()
      .filter((message) => message.type === 'work')
      .map((message) => (message as unknown as { active: boolean }).active);
  return { ...f, browser, signals };
}
function task(f: Fixture, state: Task['state'], n = 1, session: SessionId = f.state().id): Task {
  return {
    id: parseId('task', `task_0000000000000000000000000${n}`),
    sessionId: session,
    conversationId: f.store.session(session).conversationId,
    state,
    data: { agent: 'worker', title: 'Pending work' },
  };
}
function call(
  f: Fixture,
  state: Call['state'],
  extra: { remote?: RemoteMcpTask['state']; deferred?: true; scope?: string } = {},
): Call {
  const { remote, deferred, scope = 'live:test' } = extra;
  return {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: f.state().id,
    state,
    data: {
      scope,
      providerCallId: 'once',
      providerGen: 1,
      name: 'mcp_call',
      input: {},
      startedAt: f.time.clock.now(),
      ...(deferred ? { deferred } : {}),
      ...(remote
        ? {
            remoteTask: {
              server: 'fixture',
              endpoint: 'fixture-endpoint',
              account: 'fixture-account',
              tool: 'deferred_tool',
              createdAt: f.time.clock.now(),
              expiresAt: null,
              state: remote,
            },
          }
        : {}),
    },
  };
}

test('a running tool call of this voice call reports work until its outcome', async () => {
  const f = connected();
  f.store.putRecord(call(f, 'running'));
  await settle();
  expect(f.signals()).toEqual([true]);
  f.store.putRecord(call(f, 'succeeded'));
  await settle();
  expect(f.signals()).toEqual([true, false]);
  f.done();
});

test.each(['failed', 'cancelled', 'waiting_input', 'unknown'] as const)(
  'a tool call that becomes %s ends the work at once',
  async (state) => {
    const f = connected();
    f.store.putRecord(call(f, 'running'));
    await settle();
    f.store.putRecord(call(f, state));
    await settle();
    expect(f.signals()).toEqual([true, false]);
    f.done();
  },
);

test.each([
  ['a detached call', { deferred: true as const }, 'running' as const],
  ['a remote MCP task', { remote: 'working' as const }, 'succeeded' as const],
  ['a tool call of an agent task', { scope: 'agent:test' }, 'running' as const],
])('%s runs in the background and makes no signal', async (_, extra, state) => {
  const f = connected();
  f.store.putRecord(call(f, state, extra));
  await settle();
  expect(f.signals()).toEqual([]);
  f.done();
});

test('a running agent task alone makes no signal', async () => {
  const f = connected();
  f.store.putRecord(task(f, 'running'));
  await settle();
  expect(f.signals()).toEqual([]);
  f.done();
});

test('work of another conversation makes no signal in this call', async () => {
  const f = connected();
  const other = f.store.resume('/other').id;
  f.store.putRecord({ ...call(f, 'running'), sessionId: other });
  await settle();
  expect(f.signals()).toEqual([]);
  f.done();
});

test('a returning browser learns about a call that still runs', async () => {
  const f = connected();
  const token = f.browser.controls()[0]!.resumeToken;
  f.store.putRecord(call(f, 'running'));
  await settle();
  f.relay.detach(f.browser.link);
  const again = f.client();
  f.hello(again, { resumeToken: token });
  expect(again.controls().filter(({ type }) => type === 'work')).toHaveLength(1);
  f.done();
});

function delegating(toolMode?: 'client') {
  const f = fixture();
  const backend = { working: false };
  Object.defineProperty(f.live, 'delegatedWork', { get: () => backend.working });
  if (toolMode)
    Object.defineProperty(f.live, 'capabilities', {
      value: { ...f.live.capabilities, toolMode },
    });
  const connectedCall = connected(f);
  const step = async (working: boolean) => {
    backend.working = working;
    f.emit({
      type: 'providerEvent',
      providerGen: 1,
      eventType: working ? 'response.created' : 'response.failed',
      delegationId: 'delegation',
    });
    await settle();
  };
  return { ...connectedCall, backend, step };
}

test('delegated thinking counts until the delegation ends or fails', async () => {
  const f = delegating();
  await f.step(true);
  expect(f.signals()).toEqual([true]);
  await f.step(false);
  expect(f.signals()).toEqual([true, false]);
  f.done();
});

test('a delegation that shows no step for too long counts as hung', async () => {
  const f = delegating();
  await f.step(true);
  f.time.advance(delegationHangMs - 1);
  expect(f.signals()).toEqual([true]);
  f.time.advance(1);
  expect(f.signals()).toEqual([true, false]);
  await f.step(true);
  expect(f.signals()).toEqual([true, false, true]);
  f.done();
});

test('every step of a delegation starts its hang limit again', async () => {
  const f = delegating();
  for (let step = 0; step < 4; step++) {
    await f.step(true);
    f.time.advance(delegationHangMs - 1000);
  }
  expect(f.signals()).toEqual([true]);
  f.done();
});

test('the working sound setting applies to the running call', async () => {
  const listeners = new Set<() => void>();
  const setting = { on: false };
  const f = connected(
    fixture(undefined, undefined, undefined, undefined, {
      enabled: () => setting.on,
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    }),
  );
  const change = async (on: boolean) => {
    setting.on = on;
    for (const listener of listeners) listener();
    await settle();
  };
  f.store.putRecord(call(f, 'running'));
  await settle();
  expect(f.signals()).toEqual([]);
  await change(true);
  await change(false);
  expect(f.signals()).toEqual([true, false]);
  f.done();
});

test('client delegation is noticed without any event', () => {
  const f = delegating('client');
  f.backend.working = true;
  f.time.advance(500);
  expect(f.signals()).toEqual([true]);
  f.backend.working = false;
  f.time.advance(500);
  expect(f.signals()).toEqual([true, false]);
  f.done();
});
