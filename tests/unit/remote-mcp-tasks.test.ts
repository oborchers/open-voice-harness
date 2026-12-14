import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue } from '@ovh/core/contracts';
import { RemoteMcpTasks } from '../../packages/server/src/bootstrap/remote-mcp-tasks';
import { messagesFixture } from './messages-fixture';

const callId = parseId('call', 'call_00000000000000000000000001');
const target = {
  server: 'fixture',
  endpoint: 'fixture-endpoint',
  account: 'original',
  tool: 'ask_session',
};
const remoteId = 'result-1';
const reply = {
  content: [{ type: 'text', text: 'Use the debug build.' }],
  structuredContent: { answer: 'Use the debug build.' },
};

function setup(receive = true, pollIntervalMs = 1000) {
  const f = messagesFixture();
  const attempts: string[] = [];
  let account: string | undefined = target.account;
  let status: 'unavailable' | 'needs auth' | 'rejected' | 'working' | 'completed' = 'unavailable';
  const replays: string[] = [];
  let recovered = false;
  const client = {
    taskAccount: () => account,
    taskEndpoint: () => target.endpoint,
    getTask: () => {
      attempts.push(f.clock.now());
      if (status === 'rejected')
        return Promise.resolve({ status, code: -32602, message: 'Task not found' });
      if (status === 'completed')
        return Promise.resolve({
          status: 'ok' as const,
          task: {
            status,
            resultType: 'complete' as const,
            taskId: remoteId,
            createdAt: f.clock.now(),
            lastUpdatedAt: f.clock.now(),
            ttlMs: null,
            result: reply,
          },
        });
      if (status === 'working')
        return Promise.resolve({
          status: 'ok' as const,
          task: {
            status,
            resultType: 'complete' as const,
            taskId: remoteId,
            createdAt: f.clock.now(),
            lastUpdatedAt: f.clock.now(),
            ttlMs: null,
          },
        });
      return Promise.resolve({ status });
    },
    repeatTask: () => {
      replays.push(f.clock.now());
      if (recovered)
        return Promise.resolve({
          status: 'ok' as const,
          reply: {
            resultType: 'task',
            taskId: remoteId,
            status: 'working',
            createdAt: f.clock.now(),
            lastUpdatedAt: f.clock.now(),
            ttlMs: null,
          },
        });
      return Promise.resolve({ status: 'unavailable' as const });
    },
    cancelTask: () => Promise.resolve('ok' as const),
    redact: (value: unknown) => structuredClone(value) as JsonValue,
  };
  const tasks = new RemoteMcpTasks({ ...f, client: () => client });
  f.store.putRecord({
    id: callId,
    sessionId: f.sessionId,
    state: 'running',
    data: {
      scope: 'live:provider',
      providerCallId: 'question',
      providerGen: 1,
      name: 'ask_session',
      input: {},
    },
  });
  tasks.start(f.messages);
  if (receive)
    tasks.accept(callId, target, {
      taskId: remoteId,
      createdAt: f.clock.now(),
      ttlMs: null,
      pollIntervalMs,
    });
  else {
    tasks.prepare(callId, target, { request_id: callId });
    tasks.settleDispatch(callId, true);
  }
  return {
    ...f,
    tasks,
    attempts,
    replays,
    recoverReceipt: () => {
      recovered = true;
    },
    account: (value?: string) => {
      account = value;
    },
    respond: (value: typeof status) => {
      status = value;
    },
    state: () => f.store.remoteMcp.read(f.sessionId, callId)?.data.remoteTask,
    async advance(ms: number) {
      f.time.advance(ms);
      await Promise.resolve();
      await Promise.resolve();
    },
    close() {
      tasks.close();
      f.close();
    },
  };
}

test('unavailable MCP tasks back off up to a minute and expire after a day', async () => {
  const f = setup();
  try {
    for (const delay of [1000, 5000, 10000, 20000, 40000, 60000, 60000]) await f.advance(delay);
    expect(
      f.attempts.map(Date.parse).map((time, index, times) => time - (times[index - 1] ?? time)),
    ).toEqual([0, 5000, 10000, 20000, 40000, 60000, 60000]);
    const created = Date.parse(f.state()!.createdAt);
    await f.advance(24 * 60 * 60 * 1000 - (Date.parse(f.clock.now()) - created));
    await f.advance(0);
    expect(f.state()?.state).toBe('expired');
    expect(f.store.messages(f.sessionId)).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('a missing grant pauses the MCP task and the original account can resume it', async () => {
  const f = setup();
  try {
    f.account();
    await f.advance(1000);
    expect(f.attempts).toEqual([]);
    expect(f.state()).toMatchObject({ state: 'working', waitingForAuth: true });
    expect(await f.tasks.cancel(callId)).toMatchObject({ status: 'unavailable' });
    expect(f.tasks.detail(callId, 0)).toMatchObject({
      task: { waitingForAuth: true },
      result: null,
    });
    f.respond('needs auth');
    f.account(target.account);
    await f.advance(5000);
    expect(f.attempts).toHaveLength(1);
    expect(f.state()).toMatchObject({ state: 'working', waitingForAuth: true });
    f.account('renewed-grant');
    f.respond('working');
    await f.advance(10000);
    expect(f.attempts).toHaveLength(2);
    expect(f.state()).toMatchObject({ state: 'working', account: 'renewed-grant' });
    expect(f.state()?.waitingForAuth).toBeUndefined();
    f.respond('completed');
    await f.advance(1000);
    expect(f.state()).toMatchObject({
      state: 'completed',
      account: 'renewed-grant',
      result: reply,
    });
    const delivery = f.delivery.take('pause');
    expect(delivery?.envelope).toMatchObject({ kind: 'notify', source: target.server });
    expect(JSON.parse(delivery!.envelope.text)).toMatchObject({
      sender: target.server,
      quote: reply.content[0]!.text,
    });
  } finally {
    f.close();
  }
});

test('a replacement account cannot resume a handle that the server denies', async () => {
  const f = setup();
  try {
    f.account();
    await f.advance(1000);
    f.account('different');
    f.respond('rejected');
    await f.advance(5000);
    expect(f.attempts).toHaveLength(1);
    expect(f.state()?.state).toBe('unknown');
    expect(f.state()?.waitingForAuth).toBeUndefined();
  } finally {
    f.close();
  }
});

test('a lost receipt waits between attempts and is never replayed under a replacement account', async () => {
  const f = setup(false);
  try {
    await f.advance(5000);
    expect(f.replays).toHaveLength(1);
    await f.advance(9999);
    expect(f.replays).toHaveLength(1);
    f.account('different');
    await f.advance(1);
    expect(f.replays).toHaveLength(1);
    expect(f.state()?.state).toBe('unknown');
  } finally {
    f.close();
  }
});

test('the pending task list provides the next offset and retains call lookup', () => {
  const f = setup();
  try {
    for (let index = 2; index <= 11; index++) {
      const id = parseId('call', `call_${String(index).padStart(26, '0')}`);
      f.store.putRecord({
        id,
        sessionId: f.sessionId,
        state: 'running',
        data: {
          scope: 'live:provider',
          providerCallId: String(index),
          providerGen: 1,
          name: 'ask_session',
          input: {},
        },
      });
      f.tasks.prepare(id, target, { request_id: id });
    }
    expect(f.tasks.list(0)).toMatchObject({ nextOffset: 10 });
    expect(f.tasks.list(10)).toMatchObject({ tasks: [{ state: 'dispatching' }], nextOffset: null });
    expect(f.tasks.detail('temporary-result', 0)).toEqual({ status: 'unavailable' });
  } finally {
    f.close();
  }
});

test.each([0, 1])('a server poll interval of %i ms is raised to 250 ms', async (interval) => {
  const f = setup(true, interval);
  try {
    await f.advance(249);
    expect(f.attempts).toHaveLength(0);
    await f.advance(1);
    expect(f.attempts).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('a recovered receipt clears authentication and retry state while retaining the original arguments', async () => {
  const f = setup(false);
  try {
    f.account();
    await f.advance(5000);
    expect(f.state()).toMatchObject({ state: 'dispatching', retries: 2, waitingForAuth: true });
    f.account(target.account);
    f.recoverReceipt();
    await f.advance(10000);
    expect(f.state()).toMatchObject({
      state: 'working',
      taskId: remoteId,
      input: { request_id: callId },
    });
    expect(f.state()?.retries).toBeUndefined();
    expect(f.state()?.waitingForAuth).toBeUndefined();
  } finally {
    f.close();
  }
});
