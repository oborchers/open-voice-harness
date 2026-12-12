import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ApprovalScope, PendingInput, RequestAnswer } from '@ovh/core/contracts';
import { harness, clock } from './helpers';
import { timers, taskId, flush } from './agent-helper';

function setup() {
  const h = harness();
  const session = h.store.resume('/work');
  const timer = timers();
  const attention = new StateAttention(() => ({ count: 0, summary: '' }));
  const ports = {
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: timer.scheduler,
    attention,
  };
  const inputs = new PendingInputs(ports);
  const answers: RequestAnswer[] = [];
  function add(
    overrides: Omit<Partial<PendingInput>, 'approval' | 'taskId'> & {
      approval?: PendingInput['approval'];
      taskId?: PendingInput['taskId'];
    } = {},
    owner = inputs,
    callback = (answer: RequestAnswer) => {
      answers.push(answer);
      return Promise.resolve();
    },
  ) {
    const request: PendingInput = {
      requestId: parseId('req', h.ids.next('req')),
      source: 'worker',
      taskId,
      correlationId: 'call',
      kind: 'permission',
      question: 'Run tests?',
      details: { command: 'bun test a' },
      approval: { action: 'execute', target: 'bun test', context: '/work' },
      options: [
        { id: 'once', label: 'Once', kind: 'allow_once' },
        { id: 'always', label: 'Always', kind: 'allow_always' },
        { id: 'reject', label: 'Reject', kind: 'reject_once' },
      ],
      ...overrides,
    } as PendingInput;
    if (!request.approval) delete request.approval;
    if (!request.taskId) delete request.taskId;
    owner.add(request, callback);
    return request;
  }
  const approve = (input: PendingInput, scope?: ApprovalScope, optionId = 'once') =>
    inputs.answer({
      requestId: input.requestId,
      outcome: 'answered',
      optionId,
      ...(scope ? { scope } : {}),
    });
  return { ...h, inputs, ports, answers, add, approve };
}
const otherTask = parseId('task', 'task_' + '8'.repeat(26));

test('default and explicit once require another answer; task scope repeats only its exact permission pattern', async () => {
  const s = setup();
  await s.approve(s.add());
  const once = s.add();
  expect(s.inputs.list()).toHaveLength(1);
  await s.approve(once, 'once');
  const first = s.add();
  expect(s.inputs.list()).toHaveLength(1);
  await s.approve(first, 'task');
  const second = s.add({
    details: { command: 'bun test b' },
    options: [{ id: 'new-once', label: 'Once', kind: 'allow_once' }],
  });
  await flush();
  expect(s.inputs.list()).toEqual([]);
  expect(s.answers.at(-1)).toMatchObject({
    requestId: second.requestId,
    optionId: 'new-once',
    scope: 'task',
  });
  for (const change of [
    { taskId: otherTask },
    { source: 'another-worker' },
    { approval: { action: 'execute' as const, target: 'bun run', context: '/work' } },
    { approval: { action: 'read' as const, target: 'bun test', context: '/work' } },
    { approval: { action: 'execute' as const, target: 'bun test', context: '/other' } },
    { approval: undefined },
    { kind: 'input' as const },
    { options: [] },
    { correlationId: 'cancel:task' },
  ]) {
    const input = s.add(change);
    expect(s.inputs.list().some((open) => open.requestId === input.requestId)).toBe(true);
    s.inputs.expireRequest(input.requestId);
  }
  s.inputs.expireTask(taskId);
  expect(s.inputs.list()).toEqual([]);
  s.add();
  expect(s.inputs.list()).toHaveLength(1);
  s.inputs.close();
  s.store.close();
});

test('session scope crosses tasks, ends at close and never restores from durable answers', async () => {
  const s = setup();
  const first = s.add();
  await s.approve(first, 'session');
  s.inputs.expireTask(taskId);
  s.add({ taskId: otherTask });
  await flush();
  expect(s.inputs.list()).toEqual([]);
  const restored = new PendingInputs(s.ports);
  restored.restore(first, async () => {});
  s.add({ taskId: otherTask }, restored);
  expect(restored.list()).toHaveLength(1);
  s.inputs.close();
  s.add({ taskId: otherTask });
  expect(s.inputs.list()).toHaveLength(1);
  restored.close();
  s.store.close();
});

test('session grants coexist with task grants, and task-only grants disappear at task expiry', async () => {
  const s = setup();
  await s.approve(s.add(), 'task');
  await s.approve(s.add({ taskId: otherTask }), 'session');
  s.inputs.expireTask(taskId);
  s.add();
  await flush();
  expect(s.inputs.list()).toEqual([]);
  s.inputs.expireTask(otherTask);
  s.inputs.close();
  s.store.close();
});

test('unsupported scopes, forms, cancellation and rejections never create grants', async () => {
  const s = setup();
  for (const change of [
    { approval: undefined },
    { kind: 'input' as const },
    { correlationId: 'cancel:task' },
    { taskId: undefined },
  ]) {
    const input = s.add(change);
    expect(s.approve(input, 'task')).rejects.toThrow();
    await s.approve(input, 'once');
  }
  const reject = s.add();
  const declined = await s.inputs.answer({
    requestId: reject.requestId,
    outcome: 'declined',
    scope: 'session',
  });
  expect(declined).toMatchObject({ outcome: 'answered', optionId: 'reject' });
  expect(declined.scope).toBeUndefined();
  const timeout = s.add();
  await s.inputs.answer({ requestId: timeout.requestId, outcome: 'timeout' });
  const always = s.add();
  expect(await s.approve(always, 'session', 'always')).toMatchObject({ optionId: 'once' });
  const unavailable = s.add({ options: [{ id: 'always', label: 'Always', kind: 'allow_always' }] });
  expect(s.approve(unavailable, 'once', 'always')).rejects.toThrow('Persistent permission');
  s.inputs.expireTask(taskId);
  s.inputs.close();
  s.store.close();
});

test('failed forwarding and expiration during forwarding cannot establish grants', async () => {
  const s = setup();
  const failed = s.add({}, s.inputs, () => {
    return Promise.reject(new Error('lost'));
  });
  expect(s.approve(failed, 'task')).rejects.toThrow('forwarding outcome unknown');
  const next = s.add();
  expect(s.inputs.list()).toHaveLength(1);
  await s.approve(next);
  let release!: () => void;
  const delayed = s.add(
    {},
    s.inputs,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const forwarding = s.approve(delayed, 'task');
  s.inputs.expireTask(taskId);
  release();
  await forwarding;
  s.add();
  expect(s.inputs.list()).toHaveLength(1);
  s.inputs.close();
  s.store.close();
});

test('expired requests never auto-approve, and scope without a task can only be session', async () => {
  const s = setup();
  await s.approve(s.add({ taskId: undefined }), 'session');
  const expired = s.add({ expiresAt: '2020-01-01T00:00:00Z' });
  expect(s.inputs.list()).toHaveLength(1);
  s.inputs.expireRequest(expired.requestId);
  s.add({ taskId: undefined });
  await flush();
  expect(s.inputs.list()).toEqual([]);
  s.inputs.close();
  s.store.close();
});

test('ending a voice session drops only session grants and fences a pending session confirmation', async () => {
  const s = setup();
  await s.approve(s.add(), 'task');
  await s.approve(s.add({ taskId: otherTask }), 'session');
  s.inputs.endSession();
  const forOther = s.add({ taskId: otherTask });
  expect(s.inputs.list()).toHaveLength(1);
  await s.approve(forOther);
  s.add();
  await flush();
  expect(s.inputs.list()).toEqual([]);
  let release!: () => void;
  const delayed = s.add(
    { taskId: otherTask },
    s.inputs,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const forwarding = s.approve(delayed, 'session');
  s.inputs.endSession();
  release();
  await forwarding;
  s.add({ taskId: otherTask });
  expect(s.inputs.list()).toHaveLength(1);
  s.inputs.close();
  s.store.close();
});
