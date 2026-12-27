import { expect, test } from 'bun:test';
import type { RemoteMcpTask } from '@ovh/core/contracts';
import { hour, minute, remoteFixture, target } from './remote-mcp-fixture';

function setup() {
  const f = remoteFixture();
  f.tasks.start(f.messages, () => ({ kind: 'image', reference: 'none', mediaType: 'image/png' }));
  const id = f.add(1);
  return { ...f, id };
}
type Fixture = ReturnType<typeof setup>;
async function end(f: Fixture, byUser = true) {
  const ending = f.tasks.cancel(f.id, byUser);
  await f.run(10_000);
  return ending;
}
/** The task stays ended, the server is asked no more and one message says how it ended. */
async function quiet(f: Fixture, state: RemoteMcpTask['state']) {
  const asked = f.remote.requests.length;
  f.remote.status = 'completed';
  await f.run(hour);
  expect(f.remote.requests).toHaveLength(asked);
  expect(f.state()?.state).toBe(state);
  expect(f.store.messages(f.sessionId)).toHaveLength(1);
  f.tasks.close();
  f.close();
}

test('a task that the server reports as cancelled is cancelled', async () => {
  const f = setup();
  f.remote.status = 'cancelled';
  expect(await end(f)).toEqual({ status: 'cancelled', taskId: 'task-1' });
  expect(f.remote.cancels).toBe(1);
  await quiet(f, 'cancelled');
});

test('a task that keeps working after the request ends as unknown', async () => {
  const f = setup();
  expect(await end(f)).toEqual({ status: 'unknown', taskId: 'task-1' });
  expect(f.state()?.result).toEqual({ reason: 'Cancellation was requested and not confirmed' });
  await quiet(f, 'unknown');
});

test('a server that cannot be reached ends the task for the user as unknown', async () => {
  const f = setup();
  f.remote.cancel = 'unavailable';
  f.remote.status = 'unavailable';
  expect(await end(f)).toMatchObject({ status: 'unknown' });
  await quiet(f, 'unknown');
});

test('a task that already finished keeps its result', async () => {
  const f = setup();
  f.remote.cancel = 'rejected';
  f.remote.status = 'completed';
  expect(await end(f)).toMatchObject({ status: 'completed' });
  await quiet(f, 'completed');
});

test('a refused request of the model leaves the task open', async () => {
  const f = setup();
  f.remote.cancel = 'unavailable';
  expect(await end(f, false)).toEqual({
    status: 'failed',
    reason: 'MCP task cancellation unavailable',
  });
  expect(f.state()?.state).toBe('working');
  f.tasks.close();
  f.close();
});

test('a status answer that arrives after the end changes nothing', async () => {
  const f = setup();
  f.remote.status = 'completed';
  f.remote.hold = true;
  await f.run(minute);
  const release = f.remote.held!;
  f.remote.hold = false;
  f.remote.cancel = 'unavailable';
  f.remote.status = 'unavailable';
  expect(await end(f)).toMatchObject({ status: 'unknown' });
  release();
  await quiet(f, 'unknown');
});

test('the user can end a request that the server never acknowledged', async () => {
  const f = setup();
  const id = f.call(2);
  f.store.putRecord({
    id,
    sessionId: f.sessionId,
    state: 'running',
    data: {
      scope: 'live:provider',
      providerCallId: '2',
      providerGen: 1,
      name: 'ask_session',
      input: {},
    },
  });
  f.tasks.prepare(id, target, { request_id: id });
  expect(await f.tasks.cancel(id)).toEqual({ status: 'unavailable' });
  expect(await f.tasks.cancel(id, true)).toEqual({ status: 'unknown' });
  expect(f.state(2)?.result).toEqual({
    reason: 'Ended before the server acknowledged the request',
  });
  f.tasks.close();
  f.close();
});

test('a receipt that arrives after the end does not revive the task', async () => {
  const f = setup();
  const id = f.call(2);
  f.store.putRecord({
    id,
    sessionId: f.sessionId,
    state: 'running',
    data: {
      scope: 'live:provider',
      providerCallId: '2',
      providerGen: 1,
      name: 'ask_session',
      input: {},
    },
  });
  f.tasks.prepare(id, target, { request_id: id });
  await f.tasks.cancel(id, true);
  f.tasks.accept(id, target, { taskId: 'task-2', createdAt: f.clock.now(), ttlMs: null });
  await f.run(hour);
  expect(f.state(2)).toMatchObject({ state: 'unknown' });
  expect(f.remote.requests.filter((request) => request.id === 'task-2')).toHaveLength(0);
  expect(f.store.messages(f.sessionId)).toHaveLength(1);
  f.tasks.close();
  f.close();
});
