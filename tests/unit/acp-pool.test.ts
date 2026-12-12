import { expect, test } from 'bun:test';
import { AcpAdmission } from '@ovh/agents';
import { taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { AgentChannel } from '@ovh/core/contracts';
import { poolPeer } from './acp-pool-helper';
import { launch, agentId, submission, flush } from './agent-helper';

test('pool lazily starts two isolated tasks, shares retry identity, and drains FIFO', async () => {
  const p = poolPeer();
  await p.connect();
  expect(p.channels).toHaveLength(0);
  expect(p.backend.capabilities.maxConcurrentTasks).toBe(2);
  const inputs = [p.input(1), p.input(2), p.input(3), p.input(4)];
  const first = p.backend.submit(inputs[0]!);
  expect(p.backend.submit(inputs[0]!)).toEqual(first);
  expect(() => p.backend.submit({ ...inputs[0]!, prompt: taskText('Changed') })).toThrow(
    'conflict',
  );
  for (const input of inputs.slice(1)) p.backend.submit(input);
  await p.settle();
  expect(p.channels).toHaveLength(2);
  expect(inputs.map((input) => p.backend.status(input.taskId))).toEqual([
    'running',
    'running',
    'queued',
    'queued',
  ]);
  expect(
    p.events.filter((event) => event.backendSessionId).map((event) => event.backendSessionId),
  ).toEqual(['session-0', 'session-1']);
  p.update(0, 'First');
  p.update(1, 'Second');
  expect(p.backend.result(inputs[0]!.taskId).output).toBe('First');
  expect(p.backend.result(inputs[1]!.taskId).output).toBe('Second');
  p.request(0);
  p.request(1);
  const questions = p.events.filter((event) => event.type === 'request');
  expect(questions.map((event) => event.taskGeneration)).toEqual([1, 2]);
  await p.backend.answerRequest({
    requestId: questions[0]!.request!.requestId,
    outcome: 'declined',
  });
  expect(p.channels[0]!.sent.at(-1)).toMatchObject({ id: 99, result: { action: 'decline' } });
  expect(p.backend.status(inputs[1]!.taskId)).toBe('waiting_input');
  p.backend.cancel(inputs[0]!.taskId);
  expect(p.backend.status(inputs[0]!.taskId)).toBe('cancel_requested');
  expect(p.channels[1]!.sent.some((call) => call['method'] === 'session/cancel')).toBe(false);
  await p.finish(0, 'cancelled');
  expect(p.channels).toHaveLength(3);
  expect(p.backend.status(inputs[2]!.taskId)).toBe('running');
  p.backend.cancel(inputs[3]!.taskId);
  expect(p.backend.status(inputs[3]!.taskId)).toBe('cancelled');
  const count = p.events.length;
  p.update(0, 'Stale');
  expect(p.events).toHaveLength(count);
  p.channels[1]!.events.lost();
  await p.settle();
  expect(p.backend.status(inputs[1]!.taskId)).toBe('unknown');
  expect(p.backend.status(inputs[2]!.taskId)).toBe('running');
  expect(p.backend.submit(inputs[0]!)).toEqual(first);
  expect(p.channels).toHaveLength(3);
  expect(
    p.backend.answerRequest({ requestId: questions[1]!.request!.requestId, outcome: 'declined' }),
  ).rejects.toThrow('not open');
  p.backend.close();
  expect(p.backend.status(inputs[2]!.taskId)).toBe('unknown');
});

test('one runtime admission queue spans profiles and retains slots until actual exit', async () => {
  const admission = new AcpAdmission(1);
  const a = poolPeer({ admission, closedProof: true });
  const b = poolPeer({ admission });
  await a.connect();
  await b.connect();
  a.backend.submit(a.input(1));
  b.backend.submit(b.input(2));
  await a.settle();
  expect(a.channels).toHaveLength(1);
  expect(b.channels).toHaveLength(0);
  await a.finish(0);
  expect(b.channels).toHaveLength(0);
  a.channels[0]!.exit();
  await b.settle();
  expect(b.channels).toHaveLength(1);
  expect(a.backend.status(a.input(1).taskId)).toBe('completed');
  b.backend.close();
  a.backend.close();
});

test('queue overflow is typed, cancelling a queued task frees its place, restart never replays', async () => {
  const p = poolPeer({ maxConcurrentTasks: 1, queueLimit: 1 });
  await p.connect();
  p.backend.submit(p.input(1));
  await p.settle();
  p.backend.submit(p.input(2));
  await p.settle();
  p.backend.submit(p.input(3));
  await p.settle();
  expect(p.backend.result(p.input(3).taskId)).toMatchObject({
    state: 'failed',
    rejectionCode: 'queue_capacity',
  });
  p.backend.cancel(p.input(2).taskId);
  p.backend.submit(p.input(4));
  await p.settle();
  expect(p.backend.status(p.input(4).taskId)).toBe('queued');
  p.backend.close();
  expect(p.backend.status(p.input(4).taskId)).toBe('unknown');
  await p.connect();
  p.backend.submit(p.input(1));
  await p.settle();
  expect(p.channels).toHaveLength(1);
  expect(p.backend.status(parseId('task', 'task_' + '9'.repeat(26)))).toBe('unknown');
  expect(p.backend.attach(agentId, 'old')).rejects.toThrow('unavailable');
  expect(p.backend.steer(submission.taskId, submission.prompt)).rejects.toThrow('unavailable');
  expect(
    p.backend.startAgent({ ...launch, agentId: parseId('agt', 'agt_' + '9'.repeat(26)) }),
  ).rejects.toThrow('Unknown');
  expect(() =>
    p.backend.submit({ ...p.input(5), agentId: parseId('agt', 'agt_' + '9'.repeat(26)) }),
  ).toThrow('unavailable');
  p.backend.close();
});

test('failed or silent handshake releases capacity without a prompt and queued cancellation opens no process', async () => {
  for (const options of [
    { invalid: true },
    { silent: true, startTimeoutMs: 30_000 },
    { process: { open: () => Promise.reject(new Error('spawn failed')) } },
  ]) {
    const p = poolPeer(options);
    await p.connect();
    p.backend.submit(p.input(1));
    await p.settle();
    p.timer.fireAfter(30_000);
    await p.settle();
    expect(p.backend.status(p.input(1).taskId)).toBe('failed');
    expect(
      p.channels
        .flatMap((channel) => channel.sent)
        .some((call) => call['method'] === 'session/prompt'),
    ).toBe(false);
    p.backend.close();
  }
  const p = poolPeer({ maxConcurrentTasks: 1 });
  await p.connect();
  p.backend.submit(p.input(1));
  p.backend.submit(p.input(2));
  p.backend.cancel(p.input(2).taskId);
  await p.settle();
  expect(p.channels).toHaveLength(1);
  const count = p.events.length;
  p.backend.cancel(p.input(2).taskId);
  expect(p.events).toHaveLength(count);
  expect(() => p.backend.submit({ ...p.input(1), idempotencyKey: 'different' })).toThrow(
    'Duplicate',
  );
  p.backend.close();
});

test('closing or cancelling during process open closes the late channel without dispatch', async () => {
  for (const action of ['close', 'cancel'] as const) {
    let opened: (channel: AgentChannel) => void = () => {};
    const p = poolPeer({
      process: {
        open: () =>
          new Promise<AgentChannel>((resolve) => {
            opened = resolve;
          }),
      },
    });
    await p.connect();
    p.backend.submit(p.input(1));
    await flush();
    if (action === 'close') p.backend.close();
    else p.backend.cancel(p.input(1).taskId);
    let closed = 0;
    opened({
      close: () => {
        closed++;
      },
      send: () => {
        throw new Error('must not dispatch');
      },
    });
    await p.settle();
    expect(closed).toBeGreaterThan(0);
    expect(p.backend.status(p.input(1).taskId)).toBe(action === 'close' ? 'unknown' : 'cancelled');
    p.backend.close();
  }
});

test('default startup waits for the handshake or cancellation and explicit zero imposes no slot or queue limit', async () => {
  const waiting = poolPeer({ maxConcurrentTasks: 1, silent: true });
  await waiting.connect();
  const inputs = Array.from({ length: 24 }, (_, i) => waiting.input(i + 1));
  for (const input of inputs) waiting.backend.submit(input);
  await waiting.settle();
  waiting.timer.fireAfter(30_000);
  expect(waiting.backend.status(inputs[0]!.taskId)).toBe('starting');
  expect(waiting.backend.status(inputs[23]!.taskId)).toBe('queued');
  waiting.backend.cancel(inputs[0]!.taskId);
  expect(waiting.backend.status(inputs[0]!.taskId)).toBe('cancelled');
  await waiting.settle();
  expect(waiting.backend.status(inputs[1]!.taskId)).toBe('starting');
  waiting.backend.close();

  const unlimited = poolPeer({
    admission: new AcpAdmission(0),
    maxConcurrentTasks: 0,
    queueLimit: 0,
  });
  await unlimited.connect();
  for (let i = 1; i <= 7; i++) unlimited.backend.submit(unlimited.input(i));
  await unlimited.settle();
  expect(unlimited.channels).toHaveLength(7);
  expect(unlimited.backend.status(unlimited.input(7).taskId)).toBe('running');
  unlimited.backend.close();
});
