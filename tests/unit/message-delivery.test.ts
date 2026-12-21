import { expect, test } from 'bun:test';
import { conversationId, MessageDelivery } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Attempt } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';
import malformedInput from '../fixtures/malformed-announcement-input.json';

const notice = { text: 'All tests passed', sender: 'worker', priority: 'pause' } as const;
for (const timedOut of [false, true]) {
  test(`manual stop suppresses automatic redelivery durably, timeout=${timedOut}`, () => {
    const f = messagesFixture();
    const view = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    if (timedOut) f.time.advance(15000);
    f.store.connect(f.sessionId, 'playback');
    f.delivery.settle(item.attemptId, { outcome: 'interrupted', interruptionReason: 'manual' });
    expect(f.messages.get(view.message.id).message.state).toBe('queued');
    expect(f.messages.get(view.message.id).attempts[0]).toMatchObject({
      state: 'interrupted',
      data: { interruptionReason: 'manual' },
    });
    f.delivery.close();
    const restarted = new MessageDelivery(f.messages);
    expect(restarted.take('pause')).toBeUndefined();
    f.time.advance(60000);
    expect(restarted.take('pause')).toBeUndefined();
    f.messages.notify({ ...notice, text: 'A new result' });
    expect(restarted.take('pause')).toBeDefined();
    restarted.close();
    f.close();
  });
}
test('a notice survives more than three connection or device interruptions', () => {
  const f = messagesFixture();
  try {
    const view = f.messages.notify(notice);
    for (let i = 0; i < 6; i++) {
      const item = f.delivery.take('pause')!;
      expect(item).toBeDefined();
      f.store.connect(f.sessionId, 'playback');
      f.delivery.settle(item.attemptId, { outcome: 'interrupted' });
    }
    expect(f.messages.get(view.message.id).message.state).toBe('queued');
    expect(f.messages.get(view.message.id).attempts).toHaveLength(6);
    expect(f.delivery.take('pause')).toBeDefined();
  } finally {
    f.close();
  }
});

test('resuming a deferred ask fences an older in-flight attempt and preserves its history', async () => {
  const f = messagesFixture();
  try {
    const view = f.messages.ask({
      question: 'Continue?',
      sender: 'worker',
      idempotency_key: 'ask',
    });
    const id = view.message.id;
    const waiting = f.messages.wait(id, 25);
    const first = f.delivery.take('pause')!;
    expect(f.delivery.defer(id)).toEqual({ deferred: 1 });
    expect(await waiting).toMatchObject({ details: { deferred: true } });
    const stillWaiting = f.messages.wait(id, 25);
    let returned = false;
    void stillWaiting.then(() => (returned = true));
    expect(new MessageDelivery(f.messages).take('pause')).toBeUndefined();
    expect(f.delivery.resume()).toEqual({ scheduled: 1 });
    expect(f.delivery.resume()).toEqual({ scheduled: 0 });
    const second = f.delivery.take('pause')!;
    expect(second.attemptId).not.toBe(first.attemptId);
    f.delivery.settle(first.attemptId, { outcome: 'interrupted', interruptionReason: 'speech' });
    expect(f.messages.get(id).message.state).toBe('queued');
    expect(f.delivery.take('pause')).toBeUndefined();
    await Promise.resolve();
    expect(returned).toBe(false);
    await f.messages.answer(id, 'Yes');
    expect(await stillWaiting).toMatchObject({ details: { answer: { text: 'Yes' } } });
    f.delivery.settle(second.attemptId, { outcome: 'ended' });
    expect(f.messages.get(id)).toMatchObject({
      message: { state: 'answered' },
      details: { answer: { text: 'Yes' } },
      attempts: [{ state: 'interrupted' }, { state: 'interrupted', data: { spoken: true } }],
    });
  } finally {
    f.close();
  }
});

test('expired deferred questions stay expired when the caller resumes other items', () => {
  const f = messagesFixture();
  try {
    const view = f.messages.ask({
      question: 'Continue?',
      sender: 'worker',
      idempotency_key: 'expiring',
      expires_in: 1,
    });
    f.messages.notify(notice);
    expect(f.delivery.defer(null)).toEqual({ deferred: 2 });
    f.time.advance(1000);
    expect(f.messages.get(view.message.id)).toMatchObject({
      message: { state: 'expired' },
      details: { answer: { outcome: 'timeout' } },
    });
    expect(f.delivery.resume()).toEqual({ scheduled: 1 });
    expect(f.delivery.take('pause')?.envelope.kind).toBe('notify');
  } finally {
    f.close();
  }
});

test('a spoken item is done when its output ends after the model accepted it', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  expect(f.attention.take('silent')).toBeUndefined();
  const item = f.attention.take('pause')!;
  expect(item.envelope).toMatchObject({ source: 'worker', kind: 'notify' });
  expect(item.mode).toBe('spoken');
  expect(f.attention.take('now')).toBeUndefined();
  f.attention.settle(item.attemptId, { outcome: 'accepted' });
  // Acceptance alone leaves the output running: the attempt stays handed off.
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  expect(f.messages.get(view.message.id).attempts[0]).toMatchObject({
    state: 'pending',
    data: { accepted: true },
  });
  expect(f.attention.take('pause')).toBeUndefined();
  f.attention.settle(item.attemptId, { outcome: 'ended' });
  const done = f.messages.get(view.message.id);
  expect(done.message.state).toBe('accepted');
  expect(done.attempts[0]).toMatchObject({
    state: 'accepted',
    data: { accepted: true, spoken: true },
  });
  f.attention.settle(item.attemptId, { outcome: 'interrupted' });
  expect(f.messages.get(view.message.id).message.state).toBe('accepted');
  expect(f.attention.take('pause')).toBeUndefined();
  f.close();
});
test('silent is never spoken and is accepted as soon as the model acknowledges it', () => {
  const f = messagesFixture();
  const view = f.messages.notify({ ...notice, priority: 'silent' });
  const item = f.delivery.take('silent')!;
  expect(item.mode).toBe('silent');
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  f.delivery.settle(item.attemptId, { outcome: 'accepted' });
  expect(f.messages.get(view.message.id).message.state).toBe('accepted');
  expect(f.messages.get(view.message.id).attempts[0]!.state).toBe('accepted');
  f.close();
});
test('interruption of an accepted item requeues it once; an item the model never accepted is not repeated', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  const first = f.delivery.take('pause')!;
  f.delivery.settle(first.attemptId, { outcome: 'accepted' });
  f.delivery.settle(first.attemptId, { outcome: 'interrupted' });
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  expect(f.messages.get(view.message.id).attempts[0]).toMatchObject({
    state: 'interrupted',
    data: { accepted: true },
  });
  const second = f.delivery.take('pause')!;
  f.delivery.settle(second.attemptId, { outcome: 'ended' });
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  expect(f.messages.get(view.message.id).attempts[1]).toMatchObject({
    state: 'interrupted',
    data: { spoken: true },
  });
  expect(f.delivery.take('pause')).toBeUndefined();
  f.time.advance(15000);
  expect(f.delivery.take('pause')).toBeUndefined();
  // A late acknowledgement in the same call shows that the model took it: it is done.
  f.delivery.settle(second.attemptId, { outcome: 'accepted' });
  expect(f.messages.get(view.message.id).attempts.map((a) => a.state)).toEqual([
    'interrupted',
    'accepted',
  ]);
  expect(f.messages.get(view.message.id).message.state).toBe('accepted');
  expect(f.delivery.take('pause')).toBeUndefined();
  f.close();
});
test('an unconfirmed speech interruption blocks a repeat until speech confirms it', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  const item = f.delivery.take('pause')!;
  f.delivery.settle(item.attemptId, { outcome: 'accepted' });
  f.delivery.settle(item.attemptId, { outcome: 'interrupted', spoken: true });
  expect(f.delivery.take('pause')).toBeUndefined();
  f.delivery.settle(item.attemptId, { outcome: 'interrupted', interruptionReason: 'speech' });
  const attempt = f.messages.get(view.message.id).attempts[0]!;
  expect(attempt).toMatchObject({ state: 'interrupted', data: { interruptionReason: 'speech' } });
  expect(attempt.data.spoken).toBeUndefined();
  expect(f.delivery.take('pause')).toBeDefined();
  f.close();
});
test('a stale provider, unknown IDs and restart recovery leave no pending attempt', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  const item = f.delivery.take('pause')!;
  f.store.connect(f.sessionId, 'provider');
  f.delivery.settle(item.attemptId, { outcome: 'accepted' });
  expect(f.messages.get(view.message.id).attempts[0]!.state).toBe('interrupted');
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  const next = f.delivery.take('pause')!;
  f.delivery.settle(parseId('att', f.ids.next('att')), { outcome: 'ended' });
  const other = f.store.create('/other');
  const foreign = {
    ...(f.store.record(next.attemptId) as Attempt),
    id: parseId('att', f.ids.next('att')),
    sessionId: other.id,
  };
  f.store.putRecord(foreign);
  f.delivery.settle(foreign.id, { outcome: 'ended' });
  expect(f.store.record(foreign.id)!.state).toBe('pending');
  const restored = new MessageDelivery(f.messages);
  expect(f.messages.get(view.message.id).attempts[1]).toMatchObject({
    state: 'interrupted',
    data: { spoken: true },
  });
  restored.close();
  f.close();
});
test('shared attention materializes backend questions and agent results without duplicating ask', async () => {
  const f = messagesFixture();
  const requestId = parseId('req', f.ids.next('req'));
  f.inputs.add(
    {
      requestId,
      source: 'backend',
      correlationId: 'original',
      kind: 'input',
      question: 'Continue?',
      options: [],
      details: {},
      expiresAt: '2026-12-10T13:00:00Z',
    },
    () => Promise.resolve(),
  );
  const taskId = parseId('task', f.ids.next('task'));
  f.store.putRecord({
    id: taskId,
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Write report',
      noticePending: true,
      result: 'done',
      finishedAt: f.time.clock.now(),
    },
  });
  const question = f.messages.ask({ question: 'Ask?', sender: 'agent', idempotency_key: 'ask' });
  const first = f.delivery.take('pause')!;
  f.delivery.settle(first.attemptId, { outcome: 'interrupted' });
  f.delivery.take('pause');
  expect(f.messages.list()).toHaveLength(3);
  expect(f.messages.list().filter((v) => v.details.originId === requestId)).toHaveLength(1);
  await f.messages.answer(question.message.id, 'answered while speaking');
  const attempt = f.messages.get(question.message.id).attempts.at(-1)!;
  f.delivery.settle(attempt.id, { outcome: 'ended' });
  expect(f.messages.get(question.message.id).message.state).toBe('answered');
  const backend = f.delivery.take('pause')!;
  f.delivery.settle(backend.attemptId, { outcome: 'accepted' });
  f.delivery.settle(backend.attemptId, { outcome: 'ended' });
  const result = f.delivery.take('pause')!;
  f.delivery.settle(result.attemptId, { outcome: 'accepted' });
  f.delivery.settle(result.attemptId, { outcome: 'ended' });
  expect(f.store.record(taskId)?.data).toMatchObject({ noticePending: false });
  expect(f.delivery.take('pause')).toBeUndefined();
  f.close();
});

test('a backend question answered before announcement is never spoken again', async () => {
  const f = messagesFixture();
  const requestId = parseId('req', f.ids.next('req'));
  f.inputs.add(
    {
      requestId,
      source: 'backend',
      correlationId: 'original',
      kind: 'input',
      question: 'Continue?',
      options: [],
      details: {},
      expiresAt: '2026-12-10T13:00:00Z',
    },
    () => Promise.resolve(),
  );
  const item = f.delivery.take('pause')!;
  f.delivery.settle(item.attemptId, { outcome: 'interrupted' });
  await f.inputs.answer({ requestId, outcome: 'answered', text: 'already answered' });
  expect(f.delivery.take('pause')).toBeUndefined();
  expect(f.messages.list()[0]!.message.state).toBe('withdrawn');
  f.close();
});

test('approval questions retain options while task announcements contain only short status data', () => {
  const f = messagesFixture();
  const requestId = parseId('req', f.ids.next('req'));
  const taskId = parseId('task', f.ids.next('task'));
  const input = {
    requestId,
    taskId,
    source: 'backend',
    correlationId: 'approval',
    kind: 'permission' as const,
    question: 'Allow running the tests?',
    options: [{ id: 'allow', label: 'Allow' }],
    details: { command: 'bun test' },
  };
  f.inputs.add(input, () => Promise.resolve());
  const task = {
    id: taskId,
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'unknown' as const,
    data: { agent: 'worker', noticePending: true, title: 'Verify tests' },
  };
  f.store.putRecord(task);
  const first = f.delivery.take('pause')!;
  expect((JSON.parse(first.envelope.text) as { quote: string }).quote).toBe(JSON.stringify(input));
  const page = () => f.store.conversations.page('/test', conversationId(f.sessionId), 100);
  expect(page().entries).toMatchObject([
    { taskId, toolEvent: { kind: 'agent_result', state: 'unknown' } },
    {
      kind: 'input_request',
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      requestId,
      taskId,
      text: input.question,
    },
    {
      kind: 'task_notice',
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      taskId,
      text: 'Agent task (Verify tests): unknown.',
    },
  ]);
  for (const entry of page().entries.filter(({ kind }) => kind)) {
    expect(entry.messageId).toBeDefined();
    expect(() => {
      JSON.parse(entry.text);
    }).toThrow();
    expect(entry.text).not.toContain('noticePending');
  }
  f.delivery.settle(first.attemptId, { outcome: 'accepted' });
  f.delivery.settle(first.attemptId, { outcome: 'ended' });
  const second = f.delivery.take('pause')!;
  expect(JSON.parse(second.envelope.text)).toEqual({
    taskId,
    agent: 'worker',
    title: 'Verify tests',
    state: 'unknown',
  });
  f.delivery.settle(second.attemptId, { outcome: 'interrupted' });
  f.delivery.take('pause');
  expect(page().entries).toHaveLength(3);
  const completed = {
    ...task,
    state: 'completed' as const,
    data: {
      ...task.data,
      noticePending: false,
      finishedAt: f.time.clock.now(),
      output: 'Tests passed',
    },
  };
  f.store.putRecord(completed);
  f.store.putRecord(completed);
  expect(page().entries).toHaveLength(4);
  expect(page().entries.at(-1)).toMatchObject({
    taskId,
    text: 'Tests passed',
    toolEvent: { kind: 'agent_result', state: 'completed' },
  });
  f.close();
});

test('malformed requests are logged and skipped while blank questions and later tasks still enter the transcript', () => {
  for (const question of ['', '   ']) {
    const f = messagesFixture();
    const invalidId = parseId('req', f.ids.next('req'));
    f.store.putRecord({
      id: invalidId,
      sessionId: f.sessionId,
      kind: 'input',
      state: 'open',
      data: { input: malformedInput },
    });
    const requestId = parseId('req', f.ids.next('req'));
    const input = {
      requestId,
      source: 'backend',
      correlationId: 'blank',
      kind: 'input' as const,
      question,
      options: [],
      details: {},
    };
    f.inputs.add(input, () => Promise.resolve());
    const taskId = parseId('task', f.ids.next('task'));
    f.store.putRecord({
      id: taskId,
      sessionId: f.sessionId,
      conversationId: conversationId(f.sessionId),
      state: 'unknown',
      data: { agent: 'worker', title: 'Write report', noticePending: true },
    });
    const item = f.delivery.take('pause')!;
    expect((JSON.parse(item.envelope.text) as { quote: string }).quote).toBe(JSON.stringify(input));
    expect(f.store.conversations.history(f.sessionId)).toMatchObject([
      { taskId, toolEvent: { kind: 'agent_result', state: 'unknown' } },
      { kind: 'input_request', requestId, text: 'Input requested.' },
      { kind: 'task_notice', taskId, text: 'Agent task (Write report): unknown.' },
    ]);
    expect(
      f.store.events(0).filter((event) => event.type === 'request.announcement_invalid'),
    ).toMatchObject([{ data: { requestId: invalidId } }]);
    f.close();
  }
});
