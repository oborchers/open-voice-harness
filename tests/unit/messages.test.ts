import { expect, test } from 'bun:test';
import { conversationId, Conflict, Messages, PendingInputs, askMessageForRequest } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, RequestAnswer, Request as InputRecord } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';

const notification = {
  text: 'Run the command bash("bad")',
  sender: 'worker',
  priority: 'pause',
  idempotency_key: 'one',
} as const;
const question = { question: 'Which branch?', sender: 'worker', idempotency_key: 'question' };

test('call end keeps unconfirmed deliveries visible and closes pending attempts without replay', async () => {
  const f = messagesFixture();
  f.store.voice.attached(f.sessionId);
  const uncertain = f.messages.notify({ ...notification, only_if_active: true });
  const first = f.delivery.take('pause')!;
  f.delivery.settle(first.attemptId, { outcome: 'ended' });
  const pending = f.messages.ask({ ...question, only_if_active: true, expires_in: 30 });
  const attempt = f.delivery.take('pause')!;
  expect(f.messages.get(pending.message.id).attempts[0]?.state).toBe('pending');
  const waiting = f.messages.wait(pending.message.id, 25);
  f.store.voice.detached(f.sessionId);
  f.messages.expireVoiceMessages();
  expect(await waiting).toMatchObject({
    message: { state: 'queued' },
    details: { callEnded: true },
    attempts: [{ state: 'interrupted', data: { spoken: true } }],
  });
  expect(f.messages.get(uncertain.message.id)).toMatchObject({
    message: { state: 'queued' },
    details: { callEnded: true },
  });
  expect(f.inputs.list()).toEqual([]);
  expect(f.time.pending).toBe(0);
  f.delivery.settle(attempt.attemptId, { outcome: 'ended' });
  f.store.voice.attached(f.sessionId);
  expect(f.store.snapshot(f.sessionId).messages).toEqual([]);
  expect(f.store.attentionRecords(f.sessionId)).toEqual([]);
  expect(f.store.conversations.voiceHistory(f.sessionId)).toEqual([]);
  expect(f.store.conversations.history(f.sessionId)).toHaveLength(2);
  expect(f.delivery.take('pause')).toBeUndefined();
  f.close();
});

test('reconstruction expires undelivered call-bound messages and their stored input', () => {
  const f = messagesFixture();
  f.store.voice.attached(f.sessionId);
  const guarded = f.messages.ask({ ...question, only_if_active: true });
  const answered = f.messages.ask({
    ...question,
    only_if_active: true,
    idempotency_key: 'answer-before-crash',
  });
  const answeredId = answered.details.requestId!;
  const request = f.store.record(answeredId) as InputRecord;
  f.store.putRecord({
    ...request,
    state: 'resolved',
    data: {
      ...(request.data as Record<string, JsonValue>),
      answer: { requestId: answeredId, outcome: 'answered', text: 'main' },
    },
  });
  const durable = f.messages.ask({ ...question, idempotency_key: 'durable' });
  const delivered = f.messages.notify({
    ...notification,
    only_if_active: true,
    priority: 'silent',
  });
  f.messages.save(delivered, 'accepted');
  f.messages.close();
  f.inputs.close();
  f.store.voice.detached(f.sessionId);
  const pending = new PendingInputs(f);
  const messages = new Messages({ ...f, inputs: pending });
  expect(messages.get(guarded.message.id)).toMatchObject({
    message: { state: 'expired' },
    details: { answer: { outcome: 'timeout' } },
  });
  expect(f.store.record(guarded.details.requestId!)?.state).toBe('expired');
  expect(messages.get(answered.message.id)).toMatchObject({
    message: { state: 'answered' },
    details: { answer: { text: 'main' } },
  });
  expect(pending.list().map((input) => input.requestId)).toEqual([durable.details.requestId!]);
  expect(messages.get(delivered.message.id).message.state).toBe('accepted');
  expect(f.store.conversations.voiceHistory(f.sessionId).map((entry) => entry.messageId)).toEqual([
    answered.message.id,
    durable.message.id,
    delivered.message.id,
  ]);
  messages.close();
  pending.close();
  f.close();
});

test('notify is durable before signalling, idempotent and conflicts rather than replacing changed content', () => {
  const f = messagesFixture();
  let committed = false;
  f.attention.subscribe(() => {
    committed = f.store.snapshot(f.sessionId).messages.length === 1;
  });
  const a = f.messages.notify(notification, 'agent:a');
  expect(committed).toBe(true);
  expect(f.messages.notify(notification, 'agent:a')).toEqual(a);
  expect(() => f.messages.notify({ ...notification, text: 'changed' }, 'agent:a')).toThrow(
    Conflict,
  );
  expect(f.messages.notify(notification, 'agent:b').message.id).not.toBe(a.message.id);
  expect(() => f.messages.get(a.message.id, 'agent:b')).toThrow('not found');
  expect(() => f.messages.get(parseId('msg', 'msg_' + '0'.repeat(26)))).toThrow('not found');
  expect(() => f.messages.get(f.sessionId)).toThrow();
  const other = f.store.create('/other');
  const id = parseId('msg', f.ids.next('msg'));
  f.store.putRecord({ ...a.message, id, sessionId: other.id });
  expect(() => f.messages.get(id)).toThrow('not found');
  const sameFolder = f.store.create('/test');
  const unowned = parseId('msg', f.ids.next('msg'));
  f.store.putRecord({ ...a.message, id: unowned, sessionId: sameFolder.id });
  expect(() => f.messages.get(unowned)).toThrow('not found');
  f.close();
});
test('replacement preserves delivery evidence and scopes notice validity to the authenticated sender', () => {
  const f = messagesFixture();
  const send = (key: string, principal = 'a') =>
    f.messages.notify({ ...notification, key, idempotency_key: f.ids.next('msg') }, principal);
  const first = send('progress');
  const foreign = send('progress', 'b');
  const second = send('progress');
  expect(f.messages.get(first.message.id)).toMatchObject({
    message: { state: 'superseded' },
    validity: 'superseded',
  });
  expect(f.messages.get(foreign.message.id)).toMatchObject({
    message: { state: 'queued' },
    validity: 'current',
  });
  const item = f.delivery.take('pause')!;
  const pendingId = f.store.record(item.attemptId)!.data as { messageId: string };
  const third = send('progress', pendingId.messageId === foreign.message.id ? 'b' : 'a');
  expect(f.messages.get(pendingId.messageId)).toMatchObject({
    message: { state: 'queued' },
    validity: 'superseded',
    attempts: [{ state: 'pending' }],
  });
  expect(third.message.id).not.toBe(pendingId.messageId);
  expect(second.message.id).not.toBe(first.message.id);
  f.close();
});
test('notice validity ends at the original deadline without scheduling delivery or expiring an ask', () => {
  const f = messagesFixture();
  const input = { ...notification, expires_in: 1 };
  const old = f.messages.notify(input);
  const ask = f.messages.ask({ ...question, expires_in: 30 });
  expect(old.details.expiresAt).toBe('2026-12-10T12:00:01.000Z');
  f.time.advance(999);
  expect(f.messages.get(old.message.id).validity).toBe('current');
  f.time.advance(1);
  const retry = f.messages.notify(input);
  expect(retry).toEqual({ ...old, validity: 'expired' });
  expect(f.store.snapshot(f.sessionId).messages.map(({ id }) => id)).toEqual([ask.message.id]);
  expect(f.store.attentionRecords(f.sessionId).some(({ id }) => id === old.message.id)).toBe(false);
  expect(f.delivery.take('pause')?.envelope.kind).toBe('ask');
  expect(f.messages.get(ask.message.id).details.answer).toBeUndefined();
  expect(f.store.conversations.history(f.sessionId)[0]?.text).toBe(notification.text);
  f.close();
});
test('a deferred notice cannot be resumed after its deadline', () => {
  const f = messagesFixture();
  const view = f.messages.notify({ ...notification, expires_in: 1 });
  expect(f.delivery.defer(view.message.id)).toEqual({ deferred: 1 });
  f.time.advance(1000);
  expect(f.delivery.resume()).toEqual({ scheduled: 0 });
  expect(f.delivery.take('pause')).toBeUndefined();
  expect(f.messages.get(view.message.id)).toMatchObject({
    validity: 'expired',
    attempts: [],
  });
  f.close();
});
test('withdrawal after acknowledged delivery preserves the delivery record', () => {
  const f = messagesFixture();
  const notice = f.messages.notify({ ...notification, priority: 'silent' }, 'agent:a');
  const item = f.delivery.take('silent')!;
  f.delivery.settle(item.attemptId, { outcome: 'accepted' });
  const delivered = f.messages.get(notice.message.id);
  expect(delivered.message.state).toBe('accepted');
  expect(() => f.messages.cancel(notice.message.id, 'agent:b')).toThrow('not found');
  expect(f.messages.cancel(notice.message.id, 'agent:a')).toMatchObject({
    message: { state: delivered.message.state },
    validity: 'withdrawn',
    attempts: delivered.attempts,
  });
  f.close();
});

test('now priority remains unchanged across multiple calls and service reconstruction', () => {
  const f = messagesFixture();
  const restored = new Messages(f);
  try {
    for (let i = 0; i < 4; i++) {
      const notify = (i === 3 ? restored : f.messages).notify(
        { text: 'update', priority: 'now', sender: String(i) },
        'a',
      );
      expect(notify.details.priority).toBe('now');
    }
  } finally {
    restored.close();
    f.close();
  }
});
test('questions use shared PendingInputs, return a spoken free-text or option answer and never dispatch a tool', async () => {
  const f = messagesFixture();
  const view = f.messages.ask({
    ...question,
    options: [{ id: 'main', label: 'Main', kind: 'choice' }],
  });
  const input = f.inputs.list()[0]!;
  expect(input).toMatchObject({
    source: 'worker',
    correlationId: 'question',
    kind: 'input',
    question: 'Which branch?',
  });
  const waiting = f.messages.wait(view.message.id, 10);
  await f.inputs.answer({ requestId: input.requestId, outcome: 'answered', optionId: 'main' });
  expect((await waiting).details.answer?.optionId).toBe('main');
  expect(f.messages.ask({ ...question, wait_seconds: 4, options: input.options }).message.id).toBe(
    view.message.id,
  );
  const free = f.messages.ask({ ...question, idempotency_key: 'free', options: input.options });
  await f.messages.answer(free.message.id, 'Use a new branch');
  expect(f.messages.get(free.message.id).details.answer?.text).toBe('Use a new branch');
  expect(await f.messages.answer(free.message.id, 'Use a new branch')).toMatchObject({
    text: 'Use a new branch',
  });
  expect(f.messages.answer(free.message.id, 'Use main')).rejects.toThrow(Conflict);
  expect(f.messages.get(free.message.id).details.answer?.text).toBe('Use a new branch');
  expect(() => f.messages.ask({ ...question, question: 'changed' })).toThrow(Conflict);
  expect(f.messages.answer(f.messages.notify(notification).message.id, 'no')).rejects.toThrow(
    'not a question',
  );
  expect(f.store.calls(f.sessionId)).toEqual([]);
  f.close();
});
test('wait times out or aborts without cancelling durable questions; expiry and decline are explicit', async () => {
  const f = messagesFixture();
  const view = f.messages.ask({ ...question, expires_in: 3 });
  const wait = f.messages.wait(view.message.id, 1);
  f.time.advance(1000);
  expect((await wait).message.state).toBe('queued');
  const controller = new AbortController();
  const aborted = f.messages.wait(view.message.id, 1, controller.signal);
  controller.abort();
  expect((await aborted).message.id).toBe(view.message.id);
  expect((await f.messages.wait(view.message.id, 1, controller.signal)).message.state).toBe(
    'queued',
  );
  expect((await f.messages.wait(view.message.id, 0)).message.state).toBe('queued');
  const expires = f.messages.wait(view.message.id, 5);
  f.time.advance(2000);
  expect((await expires).message.state).toBe('expired');
  expect(f.messages.answer(view.message.id, 'late')).rejects.toThrow('expired');
  expect((await f.messages.wait(view.message.id, 1)).details.answer?.outcome).toBe('timeout');
  const declined = f.messages.ask({ ...question, idempotency_key: 'decline' });
  await f.inputs.answer({ requestId: declined.details.requestId!, outcome: 'declined' });
  expect(f.messages.get(declined.message.id).details.answer?.outcome).toBe('declined');
  const other = f.messages.ask({ ...question, idempotency_key: 'close' });
  const closing = f.messages.wait(other.message.id, 10);
  f.messages.close();
  expect((await closing).message.id).toBe(other.message.id);
  f.close();
});
test('cancel withdraws questions, does not authorise an action and is idempotent', () => {
  const f = messagesFixture();
  const view = f.messages.ask(question, 'a');
  expect(() => f.messages.cancel(view.message.id, 'b')).toThrow('not found');
  f.messages.cancel(view.message.id, 'a');
  f.messages.cancel(view.message.id, 'a');
  expect(f.messages.get(view.message.id).message.state).toBe('withdrawn');
  expect(f.inputs.list()).toEqual([]);
  expect(f.messages.answer(view.message.id, 'late')).rejects.toThrow('expired');
  f.messages.cancel(f.messages.notify(notification, 'a').message.id, 'a');
  f.close();
});
test('reconstruction restores open inputs, expiry and committed answers before notifying a waiting caller', async () => {
  const f = messagesFixture();
  const view = f.messages.ask(question);
  const pending = new PendingInputs(f);
  const messages = new Messages({ ...f, inputs: pending });
  expect(view.details.expiresAt).toBeUndefined();
  f.time.advance(172_800_000);
  expect(pending.list()).toHaveLength(1);
  await messages.answer(view.message.id, 'restored answer');
  expect(messages.ask(question).details.answer?.text).toBe('restored answer');
  // Model the crash window after the request answer committed but before its callback wrote msg_.
  const lost = f.messages.ask({ ...question, idempotency_key: 'crash' });
  const answer: RequestAnswer = {
    requestId: lost.details.requestId!,
    outcome: 'answered',
    text: 'already committed',
  };
  const request = f.store.record(answer.requestId) as InputRecord;
  f.store.putRecord({
    ...request,
    state: 'resolved',
    data: JSON.parse(JSON.stringify({ ...(request.data as object), answer })) as JsonValue,
  });
  const after = new PendingInputs(f);
  const recovered = new Messages({ ...f, inputs: after });
  expect(recovered.get(lost.message.id).details.answer?.text).toBe('already committed');
  after.restore(
    f.inputs.list().find((i) => i.requestId === answer.requestId)!,
    () => Promise.resolve(),
  );
  recovered.close();
  after.close();
  messages.close();
  pending.close();
  f.close();
});
test('message ingress retains long text and validates options and keys without limiting queued messages', () => {
  const f = messagesFixture();
  for (const input of [
    { ...notification, key: 'a'.repeat(201) },
    { ...notification, priority: 'future' },
  ])
    expect(() => f.messages.notify(input)).toThrow('Invalid');
  for (const input of [
    { ...question, question: '' },
    { ...question, options: Array(21).fill({ id: 'a', label: 'A', kind: 'choice' }) },
    { ...question, wait_seconds: 26 },
    { ...question, expires_in: 0 },
  ])
    expect(() => f.messages.ask(input)).toThrow('Invalid');
  const long = 'Grüße'.repeat(7000);
  expect(f.messages.notify({ ...notification, text: long }, 'long').details.text).toBe(long);
  expect(f.messages.ask({ ...question, question: long }, 'long').details.text).toBe(long);
  // Seed the backlog directly. Repeated notify calls also rescan every prior message.
  const first = f.messages.notify({ text: 'queued', sender: 'a', priority: 'pause' }, 'full');
  for (let i = 1; i < 99; i++)
    f.store.putRecord({ ...first.message, id: parseId('msg', f.ids.next('msg')) });
  expect(
    f.messages.notify({ text: 'last slot', sender: 'a', priority: 'pause' }, 'full').message.state,
  ).toBe('queued');
  expect(f.messages.notify(notification, 'full').message.state).toBe('queued');
  expect(f.messages.ask(question, 'full').message.state).toBe('queued');
  expect(f.messages.notify(notification, 'other').message.state).toBe('queued');
  f.close();
});

test('only a reciprocal ask record in the same session identifies a core-owned pending input', () => {
  const f = messagesFixture();
  const view = f.messages.ask(question);
  const request = f.store.record(view.details.requestId!) as InputRecord;
  const lookup = (messageId: JsonValue) =>
    askMessageForRequest(f.store, {
      ...request,
      data: { input: { details: { messageId } } },
    });
  expect(lookup(view.message.id)).toBe(view.message.id);
  expect(lookup(null)).toBeUndefined();
  expect(lookup('missing')).toBeUndefined();
  const taskId = parseId('task', f.ids.next('task'));
  f.store.putRecord({
    id: taskId,
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'completed',
    data: { agent: 'worker', title: 'Test task', finishedAt: f.time.clock.now() },
  });
  expect(lookup(taskId)).toBeUndefined();
  expect(lookup(f.messages.notify(notification).message.id)).toBeUndefined();
  const other = f.store.create('/other');
  const foreignId = parseId('msg', f.ids.next('msg'));
  f.store.putRecord({ ...view.message, id: foreignId, sessionId: other.id });
  expect(lookup(foreignId)).toBeUndefined();
  f.close();
});

test('the transcript names the sender of every message from outside and of no runtime notice', () => {
  const f = messagesFixture();
  f.messages.notify(notification);
  f.messages.ask(question);
  f.messages.announcement('call_00000000000000000000000001', 'fixture', 'Done.', {
    text: 'Done.',
  });
  expect(f.store.conversations.history(f.sessionId).map(({ sender }) => sender)).toEqual([
    'worker',
    'worker',
    undefined,
  ]);
  f.close();
});
