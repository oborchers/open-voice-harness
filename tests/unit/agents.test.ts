import { expect, test } from 'bun:test';
import { FakeAgent, ExternalAgent } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, AgentStatus } from '@ovh/core/contracts';
import { agentId, taskId, launch, submission, scriptedAgent, flush, timers } from './agent-helper';
import { taskText } from '@ovh/core';

const options = [
  { optionId: 'yes-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'yes-always', name: 'Allow always', kind: 'allow_always' },
  { optionId: 'no-once', name: 'Reject once', kind: 'reject_once' },
];
test('ACP start negotiates capabilities, preserves task identity and completes real protocol state', async () => {
  const s = scriptedAgent();
  expect(s.backend.listAgents()).toEqual([]);
  expect(() => s.backend.submit(submission)).toThrow('unavailable');
  expect(
    s.backend.startAgent({ ...launch, agentId: parseId('agt', 'agt_' + '4'.repeat(26)) }),
  ).rejects.toThrow('Unknown');
  await s.backend.startAgent(launch);
  expect(s.backend.listAgents()).toEqual([agentId]);
  expect(s.backend.capabilities).toMatchObject({
    steer: false,
    permissions: true,
    inputRequests: true,
    recovery: 'lost',
  });
  expect(s.backend.submit(submission)).toEqual({
    state: 'accepted',
    taskId,
    startState: 'confirmed',
    backendSessionId: 'backend-session',
  });
  expect(s.backend.submit(submission)).toEqual({
    state: 'accepted',
    taskId,
    startState: 'confirmed',
    backendSessionId: 'backend-session',
  });
  expect(() => s.backend.submit({ ...submission, prompt: taskText('changed') })).toThrow(
    'conflict',
  );
  expect(() => s.backend.submit({ ...submission, idempotencyKey: 'busy' })).toThrow('busy');
  const stop = s.backend.subscribe(() => {});
  stop();
  s.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Tests ' } });
  s.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'passed' } });
  expect(s.backend.result(taskId).output).toBe('Tests passed');
  await s.finish();
  expect(s.backend.status(taskId)).toBe('completed');
  expect(s.events.at(-1)?.type).toBe('completed');
  expect(s.backend.status(parseId('task', 'task_' + '9'.repeat(26)))).toBe('unknown');
  expect(s.backend.attach(agentId, 'x')).rejects.toThrow('unavailable');
  expect(s.backend.steer(taskId, submission.prompt)).rejects.toThrow('unavailable');
  s.backend.close();
  expect(s.channels[0]?.closed).toBe(true);
});
test('ACP merges permission action details and returns exact options without guessing', async () => {
  const s = scriptedAgent();
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  s.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'tool',
    title: 'Run tests',
    rawInput: { command: 'bun test', cwd: '/test' },
    content: [{ type: 'content', content: { type: 'text', text: 'full action' } }],
  });
  s.update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'pending' });
  s.request('session/request_permission', { toolCall: { toolCallId: 'tool' }, options });
  const request = s.events.at(-1)!.request!;
  expect(request.details).toMatchObject({
    rawInput: { command: 'bun test' },
    content: [{ type: 'content', content: { text: 'full action' } }],
  });
  expect(request.options.map((o) => o.id)).toEqual(options.map((o) => o.optionId));
  expect(
    s.backend.answerRequest({ requestId: request.requestId, outcome: 'answered', optionId: 'yes' }),
  ).rejects.toThrow('Unknown');
  await s.backend.answerRequest({
    requestId: request.requestId,
    outcome: 'answered',
    optionId: 'no-once',
  });
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({
    id: 99,
    result: { outcome: { outcome: 'selected', optionId: 'no-once' } },
  });
  expect(
    s.backend.answerRequest({ requestId: request.requestId, outcome: 'declined' }),
  ).rejects.toThrow('not open');
  s.request(
    'session/request_permission',
    {
      toolCall: { toolCallId: 'tool', title: 'Complete action', rawInput: { command: 'x' } },
      options,
    },
    100,
  );
  await s.backend.answerRequest({
    requestId: s.events.at(-1)!.request!.requestId,
    outcome: 'timeout',
  });
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({
    result: { outcome: { outcome: 'cancelled' } },
  });
  s.backend.close();
});
test('ACP form input preserves schema and routes accepted content, decline and timeout', async () => {
  const s = scriptedAgent();
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  const form = {
    mode: 'form',
    message: 'Which test?',
    requestedSchema: {
      type: 'object',
      properties: { test: { type: 'string', enum: ['unit', 'all'] } },
      required: ['test'],
    },
  };
  for (const outcome of ['answered', 'declined', 'timeout'] as const) {
    s.request('elicitation/create', form);
    const request = s.events.at(-1)!.request!;
    expect(request.details).toMatchObject(form);
    await s.backend.answerRequest({
      requestId: request.requestId,
      outcome,
      content: { test: 'unit' },
    });
    expect(s.channels[0]!.sent.at(-1)).toMatchObject({
      result: {
        action: outcome === 'answered' ? 'accept' : outcome === 'declined' ? 'decline' : 'cancel',
      },
    });
  }
  s.request('elicitation/create', form);
  await s.backend.answerRequest({
    requestId: s.events.at(-1)!.request!.requestId,
    outcome: 'answered',
    text: 'value',
  });
  s.request('elicitation/create', { mode: 'url' });
  expect(s.channels[0]!.sent.at(-1)).toHaveProperty('error');
  s.request('unknown', {});
  expect(s.channels[0]!.sent.at(-1)).toHaveProperty('error');
  s.receive({ id: 123, method: 'unknown', params: { sessionId: 'wrong' } });
  s.receive({ method: 'unknown', params: { sessionId: 'wrong' } });
  s.request('session/request_permission', { toolCall: { title: 'No options' } }, 101);
  s.backend.close();
});
test('ACP cancellation stays requested until observed cancelled; loss and stale generations never complete', async () => {
  const s = scriptedAgent();
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  expect(s.backend.cancel(taskId)).toBe('requested');
  expect(s.backend.status(taskId)).toBe('cancel_requested');
  await s.finish('cancelled');
  expect(s.backend.status(taskId)).toBe('cancelled');
  s.backend.cancel(taskId);
  await s.backend.startAgent({
    ...launch,
    startTimeoutMs: 1000,
    operationTimeoutMs: 1000,
    requestTimeoutMs: 1000,
  });
  s.backend.submit({
    ...submission,
    idempotencyKey: 'second',
    taskId: parseId('task', 'task_' + '5'.repeat(26)),
  });
  const old = s.channels[0]!;
  old.events.lost();
  old.events.line('bad');
  expect(s.events.at(-1)?.type).not.toBe('lost');
  s.channels[1]!.events.lost();
  expect(s.events.at(-1)?.type).toBe('lost');
  await flush();
  s.backend.close();
});
test('ACP rejects wrong versions and missing sessions, bounds startup and malformed transports', async () => {
  for (const options of [{ init: { protocolVersion: 2 } }, { created: {} }]) {
    const s = scriptedAgent(options);
    expect(s.backend.startAgent(launch)).rejects.toThrow();
    expect(s.channels[0]?.closed).toBe(true);
  }
  const silent = scriptedAgent({ silent: true });
  const starting = silent.backend.startAgent({ ...launch, startTimeoutMs: 100 });
  await flush();
  silent.timer.fire();
  expect(starting).rejects.toThrow('timed out');
  const s = scriptedAgent();
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  s.channels[0]!.events.line('bad');
  await flush();
  expect(s.backend.status(taskId)).toBe('unknown');
  const timed = scriptedAgent();
  await timed.backend.startAgent(launch);
  timed.backend.submit(submission);
  timed.timer.fire();
  await flush();
  expect(timed.backend.status(taskId)).toBe('running');
  expect(timed.backend.result(taskId).silenceMs).toBe(7_200_000);
  timed.backend.close();
});
test('fake backend retains compatibility and explicit unsupported operations', async () => {
  const fake = new FakeAgent(agentId);
  await fake.startAgent(launch);
  await fake.attach(agentId, 'fake');
  fake.subscribe(() => {})();
  expect(fake.result(taskId).state).toBe('unknown');
  expect(fake.steer(taskId, submission.prompt)).rejects.toThrow();
  expect(
    fake.answerRequest({ requestId: parseId('req', 'req_' + '1'.repeat(26)), outcome: 'declined' }),
  ).rejects.toThrow();
  fake.close();
});
function external() {
  const calls: { name: string; input: JsonValue }[] = [];
  let response: JsonValue = { state: 'accepted', output: 'done' };
  let fails = false;
  let hangs = false;
  const timer = timers();
  const backend = new ExternalAgent({
    agentId,
    scheduler: timer.scheduler,
    timeoutMs: 30_000,
    operations: {
      submit: 'test__send',
      status: 'test__status',
      cancel: 'test__cancel',
      steer: 'test__steer',
      answer: 'test__answer',
      result: 'test__result',
    },
    call: {
      invoke: (name, input) => {
        calls.push({ name, input });
        return hangs
          ? new Promise(() => {})
          : fails
            ? Promise.reject(new Error('lost'))
            : Promise.resolve(response);
      },
    },
  });
  return {
    backend,
    calls,
    timer,
    set: (value: JsonValue) => {
      response = value;
    },
    fail: () => {
      fails = true;
    },
    hang: () => {
      hangs = true;
    },
  };
}
test('external session maps configured MCP operations and preserves identity, answers, results and generations', async () => {
  const s = external();
  expect(s.backend.listAgents()).toEqual([]);
  expect(s.backend.startAgent(launch)).rejects.toThrow();
  expect(s.backend.attach(agentId, '')).rejects.toThrow();
  await s.backend.attach(agentId, 'session');
  expect(s.backend.listAgents()).toEqual([agentId]);
  const stop = s.backend.subscribe(() => {});
  stop();
  expect(await s.backend.submit(submission)).toEqual({
    state: 'accepted',
    taskId,
    startState: 'unconfirmed',
  });
  await s.backend.submit(submission);
  expect(s.calls.length).toBe(1);
  expect(s.calls[0]).toMatchObject({
    name: 'test__send',
    input: { session: 'session', taskId, prompt: 'Run tests' },
  });
  expect(s.backend.submit({ ...submission, prompt: taskText('new') })).rejects.toThrow('conflict');
  expect(
    s.backend.submit({ ...submission, agentId: parseId('agt', 'agt_' + '9'.repeat(26)) }),
  ).rejects.toThrow();
  for (const state of [
    'running',
    'waiting_input',
    'cancel_requested',
    'completed',
    'failed',
    'cancelled',
    'unknown',
  ]) {
    s.set({ state, output: 'result' });
    expect(await s.backend.status(taskId)).toBe(state as AgentStatus);
  }
  expect((await s.backend.result(taskId)).output).toBe('result');
  expect((await s.backend.result(parseId('task', 'task_' + '8'.repeat(26)))).state).toBe('unknown');
  await s.backend.steer(taskId, submission.prompt);
  expect(await s.backend.cancel(taskId)).toBe('requested');
  await s.backend.answerRequest({
    requestId: parseId('req', 'req_' + '7'.repeat(26)),
    outcome: 'declined',
  });
  s.backend.accept({ type: 'progress', agentId, taskId, backendGen: 0, output: 'stale' });
  s.backend.accept({ type: 'request', agentId, taskId, backendGen: 1 });
  s.backend.accept({ type: 'completed', agentId, taskId, backendGen: 1, output: 'done' });
  s.backend.close();
  expect((await s.backend.result(taskId)).state).toBe('completed');
});
test('external errors, malformed replies and operation deadlines remain unknown without repeat', async () => {
  for (const mode of ['fail', 'bad', 'timeout']) {
    const s = external();
    await s.backend.attach(agentId, 'session');
    if (mode === 'fail') s.fail();
    else if (mode === 'bad') s.set({ unexpected: true });
    else s.hang();
    const promise = s.backend.submit(submission);
    if (mode === 'timeout') s.timer.fire();
    await promise;
    expect((await s.backend.submit(submission)).taskId).toBe(taskId);
    expect(s.calls.length).toBe(1);
    const status = s.backend.status(taskId);
    if (mode === 'timeout') s.timer.fire();
    expect(await status).toBe('unknown');
    const result = s.backend.result(taskId);
    if (mode === 'timeout') s.timer.fire();
    expect((await result).state).toBe('unknown');
    s.backend.close();
  }
  const s = new ExternalAgent({
    agentId,
    call: { invoke: () => Promise.resolve(null) },
    operations: {},
    scheduler: timers().scheduler,
  });
  expect(await s.status(taskId)).toBe('unknown');
  await s.attach(agentId, 'session');
  expect(s.cancel(taskId)).rejects.toThrow('unavailable');
  s.close();
});

test('ACP cancellation resolves every permission and form request, including late requests after the turn', async () => {
  const s = scriptedAgent();
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  s.request('session/request_permission', { toolCall: { title: 'Run tests' }, options }, 901);
  s.request('session/request_permission', { toolCall: { title: 'Another test' }, options }, 902);
  s.request(
    'elicitation/create',
    { mode: 'form', message: 'Question', requestedSchema: { type: 'object', properties: {} } },
    903,
  );
  expect(s.backend.status(taskId)).toBe('waiting_input');
  s.backend.cancel(taskId);
  expect(s.backend.status(taskId)).toBe('cancel_requested');
  for (const id of [901, 902])
    expect(s.channels[0]!.sent.find((value) => value['id'] === id)).toMatchObject({
      result: { outcome: { outcome: 'cancelled' } },
    });
  expect(s.channels[0]!.sent.find((value) => value['id'] === 903)).toMatchObject({
    result: { action: 'cancel' },
  });
  s.request('session/request_permission', { toolCall: { title: 'Late request' }, options }, 904);
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({
    id: 904,
    result: { outcome: { outcome: 'cancelled' } },
  });
  await s.finish('cancelled');
  s.request('session/request_permission', { toolCall: { title: 'After turn' }, options }, 905);
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({
    id: 905,
    result: { outcome: { outcome: 'cancelled' } },
  });
  s.request('elicitation/create', { mode: 'form' }, 906);
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({ result: { action: 'cancel' } });
  s.backend.close();
});
test('ACP refusal and exhausted output limits are failures rather than completed work', async () => {
  for (const reason of ['max_tokens', 'refusal', 'max_turn_requests']) {
    const s = scriptedAgent();
    await s.backend.startAgent(launch);
    s.backend.submit(submission);
    await s.finish(reason);
    expect(s.backend.status(taskId)).toBe('failed');
    expect(s.events.at(-1)?.type).toBe('failed');
    s.backend.close();
  }
});
