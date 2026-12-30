import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { AudioWork, Call, RemoteMcpTask, SessionId, Task } from '@ovh/core/contracts';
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
      .map((message) => kind(message as unknown as AudioWork));
  return { ...f, browser, signals };
}
const kind = ({ active, waiting }: AudioWork) => (active ? 'model' : waiting ? 'waiting' : 'idle');
function task(f: Fixture, state: Task['state'], n = 1, session: SessionId = f.state().id): Task {
  return {
    id: parseId('task', `task_0000000000000000000000000${n}`),
    sessionId: session,
    conversationId: f.store.session(session).conversationId,
    state,
    data: {
      agent: 'worker',
      title: 'Pending work',
      createdAt: f.time.clock.now(),
      ...(['completed', 'failed', 'cancelled'].includes(state)
        ? { finishedAt: f.time.clock.now() }
        : {}),
    },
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
  expect(f.signals()).toEqual(['model']);
  f.store.putRecord(call(f, 'succeeded'));
  await settle();
  expect(f.signals()).toEqual(['model', 'idle']);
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
    expect(f.signals()).toEqual(['model', 'idle']);
    f.done();
  },
);

test.each([
  ['a detached call', { deferred: true as const }, 'running' as const],
  ['a remote MCP task', { remote: 'working' as const }, 'succeeded' as const],
  ['a remote MCP task being sent', { remote: 'dispatching' as const }, 'succeeded' as const],
])('%s of this call is waited for until its answer', async (_, extra, state) => {
  const f = connected();
  f.store.putRecord(call(f, state, extra));
  await settle();
  expect(f.signals()).toEqual(['waiting']);
  f.store.putRecord(call(f, 'succeeded'));
  await settle();
  expect(f.signals()).toEqual(['waiting', 'idle']);
  f.done();
});

test.each(['queued', 'accepted', 'starting', 'running'] as const)(
  'a %s agent task of this call is waited for until it ends',
  async (state) => {
    const f = connected();
    f.store.putRecord(task(f, state));
    await settle();
    f.store.putRecord(task(f, 'completed'));
    await settle();
    expect(f.signals()).toEqual(['waiting', 'idle']);
    f.done();
  },
);

test.each(['waiting_input', 'cancel_requested', 'unknown', 'cancelled', 'failed'] as const)(
  'an agent task that becomes %s is not waited for',
  async (state) => {
    const f = connected();
    f.store.putRecord(task(f, 'running'));
    await settle();
    f.store.putRecord(task(f, state));
    await settle();
    expect(f.signals()).toEqual(['waiting', 'idle']);
    f.done();
  },
);

test('a question of a task to the caller ends the wait for that task', async () => {
  const f = connected();
  f.store.putRecord(task(f, 'running'));
  await settle();
  const question = {
    id: parseId('req', 'req_00000000000000000000000001'),
    sessionId: f.state().id,
    kind: 'input' as const,
    state: 'open' as const,
    data: { input: { taskId: 'task_00000000000000000000000001' } },
  };
  f.store.putRecord(question);
  await settle();
  expect(f.signals()).toEqual(['waiting', 'idle']);
  f.store.putRecord({ ...question, state: 'resolved' });
  await settle();
  expect(f.signals()).toEqual(['waiting', 'idle', 'waiting']);
  f.done();
});

test.each([
  ['a remote MCP task that asks the caller', { remote: 'input_required' as const }],
  ['a remote MCP task with an unknown outcome', { remote: 'unknown' as const }],
  ['a tool call of an agent task', { scope: 'agent:test' }],
])('%s makes no signal', async (_, extra) => {
  const f = connected();
  f.store.putRecord(call(f, 'remote' in extra ? 'succeeded' : 'running', extra));
  await settle();
  expect(f.signals()).toEqual([]);
  f.done();
});

test('work started before this call makes no signal', async () => {
  const f = fixture();
  f.store.putRecord(task(f, 'running'));
  f.store.putRecord(call(f, 'succeeded', { remote: 'working' }));
  f.time.advance(1000);
  const later = connected(f);
  later.store.recordEvent(later.state().id, 'call.startup', { phase: 'later' });
  await settle();
  expect(later.signals()).toEqual([]);
  f.done();
});

test('typed work of this conversation during the call is waited for too', async () => {
  const f = connected();
  f.time.advance(1000);
  const typed = call(f, 'succeeded', { remote: 'working', scope: 'typed:test' });
  const data = typed.data as { startedAt?: string; remoteTask: RemoteMcpTask };
  // A typed call records no start, and the server names the time in its own notation.
  delete data.startedAt;
  data.remoteTask.createdAt = data.remoteTask.createdAt.replace('Z', '+00:00');
  f.store.putRecord(typed);
  await settle();
  expect(f.signals()).toEqual(['waiting']);
  f.done();
});

test('an agent task that another client submitted is not waited for', async () => {
  const f = connected();
  const submitted = task(f, 'running');
  f.store.putRecord({ ...submitted, data: { ...submitted.data, requester: 'mcp:client' } });
  await settle();
  expect(f.signals()).toEqual([]);
  f.done();
});

test('a returning browser learns about work that is still waited for', async () => {
  const f = connected();
  const token = f.browser.controls()[0]!.resumeToken;
  f.time.advance(1000);
  f.store.putRecord(task(f, 'running'));
  await settle();
  f.relay.detach(f.browser.link);
  f.time.advance(5000);
  const again = f.client();
  f.hello(again, { resumeToken: token });
  expect(
    again
      .controls()
      .filter(({ type }) => type === 'work')
      .map((message) => kind(message as unknown as AudioWork)),
  ).toEqual(['waiting']);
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

function delegating() {
  const f = fixture();
  const backend = { working: false };
  Object.defineProperty(f.live, 'delegatedWork', { get: () => backend.working });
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
  expect(f.signals()).toEqual(['model']);
  await f.step(false);
  expect(f.signals()).toEqual(['model', 'idle']);
  f.done();
});

test('a delegation that shows no step for too long counts as hung', async () => {
  const f = delegating();
  await f.step(true);
  f.time.advance(delegationHangMs - 1);
  expect(f.signals()).toEqual(['model']);
  f.time.advance(1);
  expect(f.signals()).toEqual(['model', 'idle']);
  await f.step(true);
  expect(f.signals()).toEqual(['model', 'idle', 'model']);
  f.done();
});

test('every step of a delegation starts its hang limit again', async () => {
  const f = delegating();
  for (let step = 0; step < 4; step++) {
    await f.step(true);
    f.time.advance(delegationHangMs - 1000);
  }
  expect(f.signals()).toEqual(['model']);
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
  expect(f.signals()).toEqual(['model', 'idle']);
  f.done();
});
