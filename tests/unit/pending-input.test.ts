import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention } from '@ovh/core';
import type { PendingInput, RequestAnswer } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { harness } from './helpers';
import { timers } from './agent-helper';
function setup() {
  let time = '2026-12-10T12:00:00.000Z';
  const clock = { now: () => time };
  const h = harness(undefined, clock);
  const session = h.store.resume('/test');
  const timer = timers();
  const attention = new StateAttention(() => ({ count: 1, summary: 'pending' }));
  const signals: string[] = [];
  attention.subscribe((p) => signals.push(p));
  const inputs = new PendingInputs({
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: timer.scheduler,
    attention,
  });
  const input: PendingInput = {
    requestId: parseId('req', h.ids.next('req')),
    source: 'backend',
    correlationId: 'original',
    kind: 'permission',
    question: 'Run test?',
    options: [
      { id: 'yes', label: 'Allow once', kind: 'allow_once' },
      { id: 'always', label: 'Allow always', kind: 'allow_always' },
      { id: 'no', label: 'Reject once', kind: 'reject_once' },
    ],
    details: { command: 'bun test' },
    expiresAt: '2026-12-10T12:05:00Z',
  };
  const answers: RequestAnswer[] = [];
  inputs.add(input, (value) => {
    answers.push(value);
    return Promise.resolve();
  });
  return {
    ...h,
    session,
    timer,
    inputs,
    input,
    answers,
    attention,
    signals,
    time: (value: string) => {
      time = value;
    },
  };
}
test('pending permissions preserve real options, reject invented choices and send decline to reject_once once', async () => {
  const s = setup();
  expect(s.signals).toEqual(['pause']);
  expect(s.attention.snapshot()).toEqual({ count: 1, summary: 'pending' });
  expect(s.inputs.list()[0]).toEqual(s.input);
  expect(
    s.inputs.answer({ requestId: s.input.requestId, outcome: 'answered', optionId: 'guess' }),
  ).rejects.toThrow('Unknown option');
  const answer = await s.inputs.answer({ requestId: s.input.requestId, outcome: 'declined' });
  expect(answer).toMatchObject({ outcome: 'answered', optionId: 'no' });
  expect(await s.inputs.answer({ requestId: s.input.requestId, outcome: 'declined' })).toEqual(
    answer,
  );
  expect(
    s.inputs.answer({ requestId: s.input.requestId, outcome: 'answered', optionId: 'yes' }),
  ).rejects.toThrow('Already answered: ');
  expect(s.answers).toEqual([answer]);
  expect(s.inputs.list()).toEqual([]);
  expect(s.store.snapshot(s.session.id).requests).toEqual([]);
  expect(s.store.record(s.input.requestId)?.state).toBe('resolved');
  const unsub = s.attention.subscribe(() => {});
  unsub();
  s.inputs.close();
  s.store.close();
});
test('input lifecycle validates records, unsupported rejection, expiry and explicit timeout', async () => {
  const s = setup();
  expect(() => s.inputs.add(s.input, () => Promise.resolve())).toThrow('already');
  expect(() => s.inputs.add({ ...s.input, expiresAt: 'invalid' }, () => Promise.resolve())).toThrow(
    'Invalid',
  );
  expect(
    s.inputs.answer({ requestId: parseId('req', 'req_' + '9'.repeat(26)), outcome: 'declined' }),
  ).rejects.toThrow('not open');
  expect(
    s.inputs.answer({ ...s.input, outcome: 'answered' } as unknown as RequestAnswer),
  ).rejects.toThrow('Invalid');
  const noReject = {
    ...s.input,
    requestId: parseId('req', s.ids.next('req')),
    options: [{ id: 'forever', label: 'Reject always', kind: 'reject_always' }],
  };
  s.inputs.add(noReject, () => Promise.resolve());
  expect(s.inputs.answer({ requestId: noReject.requestId, outcome: 'declined' })).rejects.toThrow(
    'single-use',
  );
  s.time('2026-12-10T12:06:00Z');
  expect(
    s.inputs.answer({ requestId: s.input.requestId, outcome: 'answered', optionId: 'yes' }),
  ).rejects.toThrow('expired');
  s.timer.fire();
  await Promise.resolve();
  expect(s.answers[0]?.outcome).toBe('timeout');
  expect(s.store.record(s.input.requestId)?.state).toBe('expired');
  expect(
    s.inputs.answer({ requestId: s.input.requestId, outcome: 'answered', optionId: 'yes' }),
  ).rejects.toThrow('expired');
  expect(await s.inputs.answer({ requestId: s.input.requestId, outcome: 'timeout' })).toMatchObject(
    { outcome: 'timeout' },
  );
  s.inputs.close();
  s.store.close();
});
test('shared input service validates flat forms and multi-round tool questions without inventing fields', async () => {
  const s = setup();
  const schema = {
    type: 'object',
    properties: {
      target: { type: 'string', enum: ['unit', 'all'] },
      count: { type: 'integer' },
      flags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
    },
    required: ['target'],
  };
  let input = {
    ...s.input,
    requestId: parseId('req', s.ids.next('req')),
    kind: 'input' as const,
    options: [],
    details: { requestedSchema: schema },
  };
  const answers: RequestAnswer[] = [];
  const add = () =>
    s.inputs.add(input, (answer) => {
      answers.push(answer);
      return Promise.resolve();
    });
  add();
  for (const content of [
    null,
    [],
    {},
    { target: 'bad' },
    { target: 'unit', extra: true },
    { target: 'unit', count: 1.5 },
    { target: 'unit', flags: ['bad'] },
    { target: 'unit', flags: 'a' },
  ])
    expect(
      s.inputs.answer({ requestId: input.requestId, outcome: 'answered', content }),
    ).rejects.toThrow();
  expect(s.inputs.answer({ requestId: input.requestId, outcome: 'answered' })).rejects.toThrow(
    'required',
  );
  const formAnswer = await s.inputs.answer({
    requestId: input.requestId,
    outcome: 'answered',
    content: { target: 'unit', count: 1, flags: ['a'] },
  });
  expect(
    await s.inputs.answer({
      requestId: input.requestId,
      outcome: 'answered',
      content: { flags: ['a'], count: 1, target: 'unit' },
    }),
  ).toEqual(formAnswer);
  input = { ...input, requestId: parseId('req', s.ids.next('req')) };
  add();
  await s.inputs.answer({ requestId: input.requestId, outcome: 'declined' });
  input = {
    ...input,
    requestId: parseId('req', s.ids.next('req')),
    details: {} as typeof input.details,
  };
  add();
  await s.inputs.answer({ requestId: input.requestId, outcome: 'answered', text: 'free text' });
  expect(answers.length).toBe(3);
  s.inputs.close();
  s.store.close();
});
test('lost task expires its requests and forwarding failure stays resolved without repeating the effect', async () => {
  const s = setup();
  const taskId = parseId('task', s.ids.next('task'));
  const pending = { ...s.input, requestId: parseId('req', s.ids.next('req')), taskId };
  s.inputs.add(pending, () => Promise.resolve());
  s.inputs.expireTask(taskId);
  s.inputs.expireTask(taskId);
  expect(s.store.record(pending.requestId)?.state).toBe('expired');
  let calls = 0;
  const failure = { ...s.input, requestId: parseId('req', s.ids.next('req')) };
  s.inputs.add(failure, () => {
    calls++;
    return Promise.reject(new Error('disconnected'));
  });
  const answer: RequestAnswer = {
    requestId: failure.requestId,
    outcome: 'answered',
    optionId: 'yes',
  };
  const first = s.inputs.answer(answer);
  expect(first).rejects.toThrow('unknown');
  await Promise.resolve();
  expect(s.inputs.answer(answer)).rejects.toThrow('unknown');
  expect(s.store.record(failure.requestId)?.data).toMatchObject({ forward_failed: true });
  expect(calls).toBe(1);
  expect(s.store.events(0).some((event) => event.type === 'request.forward_unknown')).toBe(true);
  s.inputs.close();
  s.store.close();
});

test('timeout forwarding errors are logged and primitive input details remain valid for free text', async () => {
  const s = setup();
  const request = {
    ...s.input,
    requestId: parseId('req', s.ids.next('req')),
    kind: 'input' as const,
    options: [],
    details: 'plain details',
  };
  s.inputs.add(request, () => Promise.reject(new Error('lost')));
  s.timer.fire();
  await Promise.resolve();
  await Promise.resolve();
  expect(s.store.events(0).some((event) => event.type === 'request.forward_unknown')).toBe(true);
  const noRequired = {
    ...request,
    requestId: parseId('req', s.ids.next('req')),
    details: { requestedSchema: { type: 'object', properties: { flag: { type: 'boolean' } } } },
  };
  s.inputs.add(noRequired, () => Promise.resolve());
  await s.inputs.answer({
    requestId: noRequired.requestId,
    outcome: 'answered',
    content: { flag: true },
  });
  s.inputs.close();
  s.store.close();
});

test('concurrent duplicate answers share forwarding failure and never report a pending effect as successful', async () => {
  const s = setup();
  const request = { ...s.input, requestId: parseId('req', s.ids.next('req')) };
  let reject: (error: Error) => void = () => {};
  let calls = 0;
  const pending = new Promise<void>((_resolve, rejectForward) => {
    reject = rejectForward;
  });
  s.inputs.add(request, () => {
    calls++;
    return pending;
  });
  const answer: RequestAnswer = {
    requestId: request.requestId,
    outcome: 'answered',
    optionId: 'yes',
  };
  const first = s.inputs.answer(answer),
    second = s.inputs.answer(answer);
  reject(new Error('stale backend generation'));
  const outcomes = await Promise.allSettled([first, second]);
  expect(outcomes.map((item) => item.status)).toEqual(['rejected', 'rejected']);
  expect(calls).toBe(1);
  expect(s.store.record(request.requestId)?.data).toMatchObject({ forward_failed: true });
  s.inputs.close();
  s.store.close();
});

test('known forwarding conflicts remain 409 through REST instead of becoming unknown outcomes', async () => {
  const { Conflict, Tokens, effectiveConfig } = await import('@ovh/core');
  const { api } = await import('../../packages/server/src/ingress/api');
  const s = setup();
  const requestId = parseId('req', s.ids.next('req'));
  s.inputs.add({ ...s.input, requestId }, () =>
    Promise.reject(new Conflict('Stale backend generation')),
  );
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store: s.store,
    tokens: new Tokens(s.db, { hash: (value) => value }, s.ids),
    sessionId: s.session.id,
    config: effectiveConfig([], false),
    origins: new Set(['http://localhost']),
    openapi: {},
    requestAnswer: (answer) => s.inputs.answer(answer),
  });
  try {
    for (let i = 0; i < 2; i++) {
      const response = await route(
        new Request('http://localhost/v1/requests/answer', {
          method: 'POST',
          headers: { Host: 'localhost' },
          body: JSON.stringify({ requestId, outcome: 'answered', optionId: 'yes' }),
        }),
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'Stale backend generation' });
    }
    expect(s.store.events(0).some((event) => event.type === 'request.forward_unknown')).toBe(false);
  } finally {
    s.inputs.close();
    s.store.close();
  }
});

test('REST repeats the accepted answer with 200 and returns 409 for a different choice', async () => {
  const { Tokens, effectiveConfig } = await import('@ovh/core');
  const { api } = await import('../../packages/server/src/ingress/api');
  const s = setup();
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store: s.store,
    tokens: new Tokens(s.db, { hash: (value) => value }, s.ids),
    sessionId: s.session.id,
    config: effectiveConfig([], false),
    origins: new Set(['http://localhost']),
    openapi: {},
    requestAnswer: (answer) => s.inputs.answer(answer),
  });
  const reply = (optionId: string) =>
    route(
      new Request('http://localhost/v1/requests/answer', {
        method: 'POST',
        headers: { Host: 'localhost' },
        body: JSON.stringify({ requestId: s.input.requestId, outcome: 'answered', optionId }),
      }),
    );
  try {
    const first = await reply('yes');
    const retry = await reply('yes');
    const changed = await reply('no');
    expect([first.status, retry.status, changed.status]).toEqual([200, 200, 409]);
    expect(await retry.json()).toEqual(await first.json());
    expect(s.answers).toHaveLength(1);
  } finally {
    s.inputs.close();
    s.store.close();
  }
});

test('an opened request is only stored: nothing waits for it or announces it', () => {
  const s = setup();
  const requestId = parseId('req', s.ids.next('req'));
  const signals = s.signals.length;
  s.inputs.open({ ...s.input, requestId });
  expect(s.store.record(requestId)).toMatchObject({
    state: 'open',
    data: { answer: null, forward_failed: false },
  });
  expect(s.inputs.list()).toEqual([s.input]);
  expect(s.signals).toHaveLength(signals);
  s.inputs.close();
});
