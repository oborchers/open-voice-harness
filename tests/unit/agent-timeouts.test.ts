import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import { virtualTime } from './time';
import { scriptedAgent, launch, submission, taskId, flush } from './agent-helper';
import { harness } from './helpers';

test('a fake ACP task runs for 60 minutes and completes without a fixed deadline', async () => {
  const time = virtualTime();
  const s = scriptedAgent(time);
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  for (let minute = 0; minute < 60; minute++) {
    time.advance(60_000);
    s.update({ sessionUpdate: 'tool_call_update', toolCallId: 'work', status: 'in_progress' });
    await flush();
    expect(s.backend.status(taskId)).toBe('running');
  }
  await s.finish();
  expect(s.backend.status(taskId)).toBe('completed');
  expect(time.pending).toBe(0);
  s.backend.close();
});

test('ACP and shared input keep questions answerable after 30 minutes and pause silence detection', async () => {
  const time = virtualTime();
  const s = scriptedAgent(time);
  const h = harness(undefined, time.clock);
  const session = h.store.resume('/test');
  const inputs = new PendingInputs({
    ...h,
    sessionId: session.id,
    clock: time.clock,
    scheduler: time.scheduler,
    attention: new StateAttention(() => ({ count: 0, summary: '' })),
  });
  s.backend.subscribe((event) => {
    if (event.request) inputs.add(event.request, (answer) => s.backend.answerRequest(answer));
  });
  await s.backend.startAgent({ ...launch, idleTimeoutMs: 600_000 });
  s.backend.submit(submission);
  s.request('elicitation/create', { mode: 'form', message: 'Which test?' });
  const request = inputs.list()[0]!;
  expect(request.expiresAt).toBeUndefined();
  time.advance(1_800_000);
  await flush();
  expect(s.backend.status(taskId)).toBe('waiting_input');
  expect(inputs.list()).toHaveLength(1);
  await inputs.answer({ requestId: request.requestId, outcome: 'answered', text: 'All tests' });
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({
    result: { action: 'accept', content: { answer: 'All tests' } },
  });
  expect(s.backend.status(taskId)).toBe('running');
  time.advance(600_000);
  await flush();
  expect(s.backend.status(taskId)).toBe('running');
  expect(s.backend.result(taskId).silenceMs).toBe(600_000);
  expect(s.channels[0]!.sent.some((message) => message['method'] === 'session/cancel')).toBe(false);
  inputs.close();
  s.backend.close();
  h.store.close();
});

test('silence warns once after two hours, keeps the process alive and clears on the next event', async () => {
  const time = virtualTime();
  const s = scriptedAgent(time);
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  time.advance(7_199_999);
  s.update({ sessionUpdate: 'plan', entries: [] });
  time.advance(7_199_999);
  expect(s.backend.status(taskId)).toBe('running');
  s.receive({ method: 'session/update', params: { sessionId: 'other', update: {} } });
  time.advance(1);
  await flush();
  expect(s.backend.status(taskId)).toBe('running');
  expect(s.backend.result(taskId).silenceMs).toBe(7_200_000);
  expect(s.channels[0]!.closed).toBe(false);
  time.advance(7_200_000);
  expect(s.events.filter((event) => event.silenceMs !== undefined)).toHaveLength(1);
  s.update({ sessionUpdate: 'plan', entries: [] });
  expect(s.backend.result(taskId).silenceMs).toBeUndefined();
  await s.finish();
  expect(s.backend.status(taskId)).toBe('completed');
  expect(time.pending).toBe(0);
  s.backend.close();
});

test('profile can disable silence protection or opt into operation and request deadlines', async () => {
  const time = virtualTime();
  const s = scriptedAgent(time);
  await s.backend.startAgent({ ...launch, idleTimeoutMs: 0 });
  s.backend.submit(submission);
  time.advance(86_400_000);
  expect(s.backend.status(taskId)).toBe('running');
  s.backend.cancel(taskId);
  await s.finish('cancelled');
  expect(s.backend.status(taskId)).toBe('cancelled');
  await s.backend.startAgent({ ...launch, operationTimeoutMs: 1000, requestTimeoutMs: 500 });
  s.backend.submit({ ...submission, idempotencyKey: 'next' });
  s.request('elicitation/create', { mode: 'form', message: 'test' });
  expect(s.events.at(-1)?.request?.expiresAt).toBeDefined();
  time.advance(1000);
  await flush();
  expect(s.backend.status(taskId)).toBe('unknown');
  expect(time.pending).toBe(0);
  s.backend.close();
});

test('silence after an explicit cancellation can close an unresponsive process', async () => {
  const time = virtualTime();
  const s = scriptedAgent(time);
  await s.backend.startAgent({ ...launch, idleTimeoutMs: 600_000 });
  s.backend.submit(submission);
  s.request('elicitation/create', { mode: 'form', message: 'Which test?' });
  s.backend.cancel(taskId);
  expect(s.backend.status(taskId)).toBe('cancel_requested');
  time.advance(600_000);
  await flush();
  expect(s.backend.status(taskId)).toBe('unknown');
  expect(s.channels[0]!.closed).toBe(true);
  expect(time.pending).toBe(0);
  s.backend.close();
});
