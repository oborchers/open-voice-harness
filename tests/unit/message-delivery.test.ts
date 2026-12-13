import { expect, test } from 'bun:test';
import { conversationId, MessageDelivery } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Attempt, DeliveryEvidence, PlaybackProgress } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';
import malformedInput from '../fixtures/malformed-announcement-input.json';

const notice = { text: 'All tests passed', sender: 'worker', priority: 'pause' } as const;
const proof: DeliveryEvidence = {
  accepted: true,
  attribution: 'observed',
  endConfirmed: true,
  deviceKnown: true,
  uninterrupted: true,
  segment: 7,
  start: 0,
  end: 100,
  rendered: 100,
};
const progress = (): PlaybackProgress => ({
  clientGen: 0,
  providerGen: 0,
  playbackEpoch: 0,
  segment: 7,
  received: 100,
  rendered: 100,
  discarded: 0,
  missing: 0,
  concealed: 0,
  state: 'running',
  status: 'uncertain',
  positionConfidence: 'exact',
  samplePosition: 100,
  evidence: { attribution: 'observed', endConfirmed: true, deviceKnown: true, uninterrupted: true },
});
for (const timedOut of [false, true]) {
  test(`manual stop suppresses automatic redelivery durably, timeout=${timedOut}`, () => {
    const f = messagesFixture();
    const view = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    if (timedOut) f.time.advance(15000);
    f.store.connect(f.sessionId, 'playback');
    f.delivery.settle(item.attemptId, { outcome: 'interrupted', interruptionReason: 'manual' });
    expect(f.messages.get(view.message.id).message.state).toBe('uncertain');
    expect(f.messages.get(view.message.id).attempts[0]!.state).toBe('interrupted');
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
    f.delivery.settle(second.attemptId, { outcome: 'uncertain' });
    expect(f.messages.get(id)).toMatchObject({
      message: { state: 'answered' },
      details: { answer: { text: 'Yes' } },
      attempts: [{ state: 'interrupted' }, { state: 'uncertain' }],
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

test('heard requires accepted injection, observed complete content and all samples rendered by current client', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  expect(f.attention.take('silent')).toBeUndefined();
  const item = f.attention.take('pause')!;
  expect(item.envelope).toMatchObject({ source: 'worker', kind: 'notify' });
  expect(item.mode).toBe('spoken');
  expect(f.attention.take('now')).toBeUndefined();
  f.attention.settle(item.attemptId, {
    outcome: 'played',
    progress: { ...progress(), rendered: 99 },
  });
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  f.attention.settle(item.attemptId, { outcome: 'accepted' });
  f.attention.settle(item.attemptId, { outcome: 'attributed', evidence: proof });
  f.attention.settle(item.attemptId, {
    outcome: 'played',
    progress: { ...progress(), clientGen: 1 },
  });
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  f.attention.settle(item.attemptId, { outcome: 'played', progress: progress() });
  const heard = f.messages.get(view.message.id);
  expect(heard.message.state).toBe('heard');
  expect(heard.attempts[0]!.state).toBe('heard');
  f.attention.settle(item.attemptId, { outcome: 'uncertain' });
  expect(f.messages.get(view.message.id).message.state).toBe('heard');
  expect(f.attention.take('pause')).toBeUndefined();
  f.close();
});
test('a session reply is never offered again after confirmed playback and a retry', () => {
  const f = messagesFixture();
  try {
    const reference = 'live-reference';
    const questions = f.store.sessionQuestions;
    questions.begin(reference, f.sessionId, 'worker', 'How did the tests go?');
    const reply = { ...notice, in_reply_to: reference };
    const notify = () => f.messages.notify(reply, 'token:worker', 'worker');
    const view = notify();
    const item = f.delivery.take('pause')!;
    expect(JSON.parse(item.envelope.text)).toMatchObject({
      quote: notice.text,
      replyToQuestion: 'How did the tests go?',
    });
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.delivery.settle(item.attemptId, { outcome: 'attributed', evidence: proof });
    f.delivery.settle(item.attemptId, { outcome: 'played', progress: progress() });
    f.store.voice.attached(f.sessionId);
    expect(notify()).toMatchObject({
      message: { id: view.message.id, state: 'heard' },
      attempts: [{ state: 'heard' }],
    });
    expect(f.delivery.take('pause')).toBeUndefined();
  } finally {
    f.close();
  }
});
test('missing or partial evidence can never manufacture heard', () => {
  for (const change of [
    { attribution: 'estimated' },
    { endConfirmed: false },
    { uninterrupted: false },
    { accepted: false },
    { start: 110 },
    { end: 0 },
  ]) {
    const f = messagesFixture();
    const view = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.delivery.settle(item.attemptId, {
      outcome: 'attributed',
      evidence: { ...proof, ...change } as DeliveryEvidence,
    });
    f.delivery.settle(item.attemptId, { outcome: 'played', progress: progress() });
    expect(f.messages.get(view.message.id).message.state).toBe('queued');
    f.close();
  }
  for (const change of [
    { segment: 8 },
    { rendered: 99 },
    { samplePosition: 99 },
    { positionConfidence: 'estimated' },
    { evidence: undefined },
  ]) {
    const f = messagesFixture();
    const view = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.delivery.settle(item.attemptId, { outcome: 'attributed', evidence: proof });
    f.delivery.settle(item.attemptId, {
      outcome: 'played',
      progress: { ...progress(), ...change } as PlaybackProgress,
    });
    expect(f.messages.get(view.message.id).message.state).toBe('queued');
    f.close();
  }
});
test('silent is never spoken and is context_accepted only after provider acknowledgement', () => {
  const f = messagesFixture();
  const view = f.messages.notify({ ...notice, priority: 'silent' });
  const item = f.delivery.take('silent')!;
  expect(item.mode).toBe('silent');
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  f.delivery.settle(item.attemptId, { outcome: 'accepted' });
  expect(f.messages.get(view.message.id).message.state).toBe('context_accepted');
  expect(f.messages.get(view.message.id).attempts[0]!.state).toBe('context_accepted');
  f.close();
});
test('interruption requeues but unknown hearing never retries automatically', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  const first = f.delivery.take('pause')!;
  f.delivery.settle(first.attemptId, { outcome: 'interrupted' });
  expect(f.messages.get(view.message.id).message.state).toBe('queued');
  const second = f.delivery.take('pause')!;
  f.delivery.settle(second.attemptId, { outcome: 'uncertain' });
  expect(f.messages.get(view.message.id).message.state).toBe('uncertain');
  expect(f.delivery.take('pause')).toBeUndefined();
  f.time.advance(15000);
  expect(f.messages.get(view.message.id).message.state).toBe('uncertain');
  expect(f.delivery.take('pause')).toBeUndefined();
  f.delivery.settle(second.attemptId, { outcome: 'accepted' });
  expect(f.messages.get(view.message.id).attempts.map((a) => a.state)).toEqual([
    'interrupted',
    'uncertain',
  ]);
  f.close();
});
test('stale epochs requeue, unknown IDs do nothing and pending attempts recover after restart', () => {
  const f = messagesFixture();
  const view = f.messages.notify(notice);
  const item = f.delivery.take('pause')!;
  f.store.connect(f.sessionId, 'playback');
  f.delivery.settle(item.attemptId, { outcome: 'played', progress: progress() });
  expect(f.messages.get(view.message.id).attempts[0]!.state).toBe('interrupted');
  const next = f.delivery.take('pause')!;
  f.delivery.settle(parseId('att', f.ids.next('att')), { outcome: 'uncertain' });
  const other = f.store.create('/other');
  const foreign = {
    ...(f.store.record(next.attemptId) as Attempt),
    id: parseId('att', f.ids.next('att')),
    sessionId: other.id,
  };
  f.store.putRecord(foreign);
  f.delivery.settle(foreign.id, { outcome: 'uncertain' });
  expect(f.store.record(foreign.id)!.state).toBe('pending');
  const restored = new MessageDelivery(f.messages);
  expect(f.messages.get(view.message.id).attempts[1]!.state).toBe('uncertain');
  restored.close();
  f.close();
});
test('player interruption and underrun never count as full delivery', () => {
  for (const change of [
    { status: 'interrupted' },
    { discarded: 1 },
    { missing: 1 },
    { concealed: 1 },
    { state: 'suspended' },
  ]) {
    const f = messagesFixture();
    const view = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, {
      outcome: 'played',
      progress: { ...progress(), ...change } as PlaybackProgress,
    });
    expect(['queued', 'uncertain']).toContain(f.messages.get(view.message.id).message.state);
    expect(f.messages.get(view.message.id).attempts[0]!.state).not.toBe('heard');
    f.close();
  }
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
  f.delivery.settle(attempt.id, { outcome: 'uncertain' });
  expect(f.messages.get(question.message.id).message.state).toBe('answered');
  const backend = f.delivery.take('pause')!;
  f.delivery.settle(backend.attemptId, { outcome: 'accepted' });
  f.delivery.settle(backend.attemptId, { outcome: 'attributed', evidence: proof });
  f.delivery.settle(backend.attemptId, { outcome: 'played', progress: progress() });
  const result = f.delivery.take('pause')!;
  f.delivery.settle(result.attemptId, { outcome: 'accepted' });
  f.delivery.settle(result.attemptId, { outcome: 'attributed', evidence: proof });
  f.delivery.settle(result.attemptId, { outcome: 'played', progress: progress() });
  expect(f.store.record(taskId)?.data).toMatchObject({ noticePending: false });
  expect(f.delivery.take('pause')).toBeUndefined();
  f.close();
});

test('delivery evidence may arrive in any order and may describe a later source interval', () => {
  for (const order of [
    ['accepted', 'attributed', 'played'],
    ['played', 'attributed', 'accepted'],
    ['played', 'accepted', 'attributed'],
  ] as const) {
    const f = messagesFixture();
    const message = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    for (const outcome of order)
      f.delivery.settle(item.attemptId, {
        outcome,
        evidence: { ...proof, start: 100, end: 200 },
        progress: { ...progress(), received: 200, rendered: 200, samplePosition: 200 },
      });
    expect(f.messages.get(message.message.id).message.state).toBe('heard');
    f.close();
  }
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
  for (const entry of page().entries) {
    expect(entry.messageId).toBeDefined();
    expect(() => {
      JSON.parse(entry.text);
    }).toThrow();
    expect(entry.text).not.toContain('noticePending');
  }
  f.delivery.settle(first.attemptId, { outcome: 'accepted' });
  f.delivery.settle(first.attemptId, { outcome: 'attributed', evidence: proof });
  f.delivery.settle(first.attemptId, { outcome: 'played', progress: progress() });
  const second = f.delivery.take('pause')!;
  expect(JSON.parse(second.envelope.text)).toEqual({
    taskId,
    agent: 'worker',
    title: 'Verify tests',
    state: 'unknown',
  });
  f.delivery.settle(second.attemptId, { outcome: 'interrupted' });
  f.delivery.take('pause');
  expect(page().entries).toHaveLength(2);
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
  expect(page().entries).toHaveLength(3);
  expect(page().entries[2]).toMatchObject({ taskId, text: 'Tests passed' });
  expect(page().entries[2]!.kind).toBeUndefined();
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
      { kind: 'input_request', requestId, text: 'Input requested.' },
      { kind: 'task_notice', taskId, text: 'Agent task (Write report): unknown.' },
    ]);
    expect(
      f.store.events(0).filter((event) => event.type === 'request.announcement_invalid'),
    ).toMatchObject([{ data: { requestId: invalidId } }]);
    f.close();
  }
});
