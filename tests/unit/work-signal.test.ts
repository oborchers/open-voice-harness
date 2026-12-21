import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { Call, RemoteMcpTask, SessionId, Task } from '@ovh/core/contracts';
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
function call(f: Fixture, state: Call['state'], remote?: RemoteMcpTask['state']): Call {
  return {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: f.state().id,
    state,
    data: {
      scope: 'live:test',
      providerCallId: 'once',
      providerGen: 1,
      name: 'mcp_call',
      input: {},
      startedAt: f.time.clock.now(),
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

test('a running tool call of the call reports work until its outcome', async () => {
  const f = connected();
  f.store.putRecord(call(f, 'running'));
  await settle();
  expect(f.signals()).toEqual([true]);
  f.store.putRecord(call(f, 'failed'));
  await settle();
  expect(f.signals()).toEqual([true, false]);
  f.done();
});

test.each(['queued', 'accepted', 'starting', 'waiting_input', 'unknown'] as const)(
  'a %s task is not reported as running work',
  async (state) => {
    const f = connected();
    f.store.putRecord(task(f, state));
    f.store.putRecord(call(f, 'waiting_input'));
    await settle();
    expect(f.signals()).toEqual([]);
    f.done();
  },
);

test('two parallel tasks stay one piece of work and a question ends it', async () => {
  const f = connected();
  f.store.putRecord(task(f, 'running', 1));
  await settle();
  f.store.putRecord(task(f, 'running', 2));
  await settle();
  expect(f.signals()).toEqual([true, true]);
  f.store.putRecord(task(f, 'waiting_input', 1));
  await settle();
  expect(f.signals()).toEqual([true, true]);
  f.store.putRecord(task(f, 'waiting_input', 2));
  await settle();
  expect(f.signals()).toEqual([true, true, false]);
  f.done();
});

test('work of another conversation makes no signal in this call', async () => {
  const f = connected();
  const other = f.store.resume('/other').id;
  f.store.putRecord(task(f, 'running', 1, other));
  await settle();
  expect(f.signals()).toEqual([]);
  f.done();
});

test('a remote MCP task counts while the server works on it, not while it asks', async () => {
  const f = connected();
  f.store.putRecord(call(f, 'succeeded', 'working'));
  await settle();
  f.store.putRecord(call(f, 'succeeded', 'input_required'));
  await settle();
  expect(f.signals()).toEqual([true, false]);
  f.done();
});

test('a returning browser learns about work that still runs', async () => {
  const f = connected();
  const token = f.browser.controls()[0]!.resumeToken;
  f.store.putRecord(task(f, 'running'));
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
  return { ...connected(f), backend };
}

test('delegated backend work counts unless a voice call waits for the caller', async () => {
  const f = delegating();
  f.backend.working = true;
  f.emit({ type: 'providerEvent', providerGen: 1, eventType: 'response.created' });
  await settle();
  expect(f.signals()).toEqual([true]);
  f.store.putRecord(call(f, 'waiting_input'));
  await settle();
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
