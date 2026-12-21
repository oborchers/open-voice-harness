import { poolPeer } from './acp-pool-helper';
import claudeTask from '../fixtures/acp-activity/claude-task.json';
import claudePlan from '../fixtures/acp-activity/claude-plan.json';
import { answerArgs, statusArgs } from '../fixtures/tool-args';
import { Tokens, effectiveConfig } from '@ovh/core';
import { api } from '../../packages/server/src/ingress/api';
import { McpDispatch } from '../../packages/server/src/ingress/mcp-dispatch';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { formatReport } from '../../packages/server/src/bootstrap/report';
import { expect, test } from 'bun:test';
import {
  AgentTasks,
  PendingInputs,
  StateAttention,
  taskText,
  Messages,
  MessageDelivery,
} from '@ovh/core';
import { registerAgentTools } from '@ovh/agents';
import type {
  JsonValue,
  LiveTool,
  RequestAnswer,
  AgentBackend,
  AgentAcceptance,
  Scheduler,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { harness, clock } from './helpers';
import { virtualTime } from './time';
import { scriptedAgent, agentId, flush } from './agent-helper';

function setup(backend?: AgentBackend, connect?: () => Promise<void>, scheduler?: Scheduler) {
  const h = harness();
  const session = h.store.resume('/task-test');
  const script = scriptedAgent();
  const signals: string[] = [];
  const attention = new StateAttention(() => ({ count: 0, summary: '' }));
  attention.subscribe((p) => signals.push(p));
  const inputs = new PendingInputs({
    store: h.store,
    sessionId: session.id,
    clock,
    scheduler: script.timer.scheduler,
    attention,
  });
  const agents = new AgentTasks({
    store: h.store,
    sessionId: session.id,
    clock,
    ids: h.ids,
    inputs,
    attention,
    scheduler: scheduler ?? script.timer.scheduler,
    startFailure: 'The start could not be confirmed.',
    cancellation: {
      question: 'Cancel {title} on {agent}?',
      confirm: 'Cancel',
      decline: 'Continue',
    },
    silenceNotice: '{agent} has sent no events for {minutes} minutes. Should I cancel it?',
  });
  agents.register(
    'worker',
    agentId,
    backend ?? script.backend,
    connect ??
      (() =>
        script.backend.startAgent({
          agentId,
          cwd: '/test',
          command: 'fake',
          args: [],
          rules: [],
          skills: [],
          mcpServers: [],
        })),
  );
  return {
    ...h,
    session,
    script,
    signals,
    attention,
    inputs,
    agents,
    close: () => {
      agents.close();
      inputs.close();
      h.store.close();
    },
  };
}
async function running(s: ReturnType<typeof setup>) {
  await s.agents.start('worker');
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
  await flush();
  return accepted;
}

test('agent service durably accepts before dispatch, deduplicates, announces completion and retains output', async () => {
  const s = setup();
  expect(s.agents.list()).toMatchObject([{ name: 'worker' }]);
  const accepted = await running(s);
  expect(s.agents.result(accepted.taskId).state).toBe('running');
  expect(s.store.record(accepted.taskId)).toMatchObject({
    data: { agent: 'worker', title: 'Run tests' },
    conversationId: s.session.conversationId,
  });
  expect(s.agents.submit('worker', taskText('Run tests'), 'one')).toEqual(accepted);
  expect(() => s.agents.submit('worker', taskText('different'), 'one')).toThrow('different');
  expect(() => s.agents.submit('missing', taskText('Run tests'), 'two')).toThrow('Unknown');
  expect(() =>
    s.agents.register('worker', agentId, s.script.backend, () => Promise.resolve()),
  ).toThrow('Duplicate');
  s.script.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Passed' },
  });
  expect((await s.agents.status(accepted.taskId)).output).toBe('Passed');
  expect(s.agents.steer(accepted.taskId, taskText('new'))).rejects.toThrow('unavailable');
  await s.script.finish();
  expect(s.agents.result(accepted.taskId)).toMatchObject({ state: 'completed', output: 'Passed' });
  expect(s.store.conversations.history(s.session.id)).toMatchObject([
    {
      taskId: accepted.taskId,
      toolEvent: { kind: 'agent_call', source: 'worker', tool: 'agent_submit', state: 'running' },
    },
    {
      taskId: accepted.taskId,
      toolEvent: {
        kind: 'agent_result',
        source: 'worker',
        tool: 'agent_submit',
        state: 'completed',
      },
      text: 'Passed',
    },
  ]);
  expect(s.store.conversations.voiceHistory(s.session.id)).toEqual([]);
  expect(s.store.record(accepted.taskId)?.data).toHaveProperty('finishedAt', clock.now());
  expect(s.signals).toEqual(['pause']);
  const rows = s.store.conversations.inbox;
  const entry = rows.outcomeRevision(s.session.id, accepted.taskId)!;
  await s.agents.fetchResult(accepted.taskId);
  expect(rows.preferences.state(entry.id, entry.revision)).toBe('unread');
  await s.agents.fetchResult(accepted.taskId, true);
  expect(rows.preferences.state(entry.id, entry.revision)).toBe('read');
  expect(await s.agents.cancel(accepted.taskId)).toBe('requested');
  expect(() => s.agents.result(parseId('task', 'task_' + '9'.repeat(26)))).toThrow('Unknown');
  const foreign = s.store.create('/other');
  const foreignTask = parseId('task', s.ids.next('task'));
  s.store.putRecord({
    id: foreignTask,
    sessionId: foreign.id,
    conversationId: foreign.conversationId,
    state: 'completed',
    data: { agent: 'worker', title: 'Other task', finishedAt: clock.now() },
  });
  expect(() => s.agents.result(foreignTask)).toThrow('Unknown');
  s.close();
});
test('agent service shares pending permission path and validates stored option before backend forwarding', async () => {
  const s = setup();
  const { taskId } = await running(s);
  s.script.request('session/request_permission', {
    toolCall: { toolCallId: 'tool', title: 'Run tests' },
    options: [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject', name: 'Reject once', kind: 'reject_once' },
    ],
  });
  expect(s.agents.result(taskId).state).toBe('waiting_input');
  const input = s.inputs.list()[0]!;
  expect(
    s.inputs.answer({ requestId: input.requestId, outcome: 'answered', optionId: 'not-real' }),
  ).rejects.toThrow('Unknown option');
  await s.inputs.answer({ requestId: input.requestId, outcome: 'declined' });
  expect(s.script.channels[0]!.sent.at(-1)).toMatchObject({
    result: { outcome: { outcome: 'selected', optionId: 'reject' } },
  });
  expect(s.agents.result(taskId).state).toBe('running');
  await s.agents.cancel(taskId);
  expect(s.agents.result(taskId).state).toBe('cancel_requested');
  await s.script.finish('cancelled');
  expect(s.agents.result(taskId).state).toBe('cancelled');
  s.close();
});
test('agent loss expires pending input, rejects stale generation and startup cannot leave phantom running tasks', async () => {
  const s = setup();
  const { taskId } = await running(s);
  s.script.request('elicitation/create', {
    mode: 'form',
    message: 'Question',
    requestedSchema: { type: 'object', properties: {} },
  });
  s.script.channels[0]!.events.lost();
  await flush();
  expect(s.agents.result(taskId).state).toBe('unknown');
  expect(s.inputs.list()).toEqual([]);
  const requestId = parseId('req', s.ids.next('req'));
  s.store.putRecord({
    id: requestId,
    sessionId: s.session.id,
    kind: 'input',
    state: 'open',
    data: {},
  });
  const task = parseId('task', s.ids.next('task'));
  s.store.putRecord({
    id: task,
    sessionId: s.session.id,
    conversationId: s.session.conversationId,
    state: 'running',
    data: { agent: 'worker', title: 'Existing task' },
  });
  const again = new AgentTasks({
    store: s.store,
    sessionId: s.session.id,
    clock,
    ids: s.ids,
    inputs: s.inputs,
    attention: s.attention,
    scheduler: s.script.timer.scheduler,
    startFailure: 'The start could not be confirmed.',
    cancellation: {
      question: 'Cancel {title} on {agent}?',
      confirm: 'Cancel',
      decline: 'Continue',
    },
    silenceNotice: '{agent} has sent no events for {minutes} minutes. Should I cancel it?',
  });
  expect(s.store.record(task)?.state).toBe('unknown');
  expect(s.store.record(requestId)?.state).toBe('expired');
  expect(s.store.records(s.session.id).length).toBeGreaterThan(0);
  again.close();
  s.close();
});
test('failed startup is reported once and retry can start later without repeating an uncertain task', async () => {
  const s = setup(undefined, () => Promise.reject(new Error('no executable')));
  const accepted = s.agents.submit('worker', taskText('test'), 'one');
  await flush();
  await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('failed');
  expect(s.store.conversations.history(s.session.id).at(-1)).toMatchObject({
    toolEvent: { kind: 'agent_result', state: 'failed' },
    text: 'The start could not be confirmed.',
  });
  expect(s.signals).toEqual(['pause']);
  const started = s.agents.start('worker');
  expect(started).rejects.toThrow('no executable');
  s.close();
});
test('agent tool definitions register without a second dispatcher and forward exact answer fields', async () => {
  const s = setup();
  const tools = new Map<
    string,
    { definition: LiveTool; handler: (input: JsonValue) => Promise<JsonValue> }
  >();
  const answers: RequestAnswer[] = [];
  registerAgentTools({
    registry: {
      register: (definition, handler) => {
        tools.set(definition.name, { definition, handler });
      },
    },
    agents: s.agents,
    prompt: taskText,
    answer: (value) => {
      answers.push(value);
      return Promise.resolve(value);
    },
  });
  const call = (name: string, args: JsonValue = {}) => tools.get(name)!.handler(args);
  expect(tools.size).toBe(6);
  expect(await call('agent_list')).toMatchObject([{ name: 'worker', kind: 'local_agent' }]);
  await call('agent_start', { agent: 'worker' });
  const accepted = (await call('agent_submit', {
    agent: 'worker',
    prompt: 'Run tests',
    idempotency_key: 'one',
  })) as { taskId: string };
  await flush();
  await call('status', statusArgs(accepted.taskId));
  expect(call('answer', answerArgs(accepted.taskId, { text: 'new' }))).rejects.toThrow();
  await call('agent_cancel', { task_id: accepted.taskId });
  const requestId = parseId('req', s.ids.next('req'));
  await call(
    'answer',
    answerArgs(requestId, {
      option_id: 'exact',
      text: 'words',
      content_json: JSON.stringify({ target: 'unit' }),
      scope: 'task',
    }),
  );
  await call('answer', answerArgs(requestId, { decline: true }));
  expect(answers[0]).toEqual({
    requestId,
    outcome: 'answered',
    optionId: 'exact',
    text: 'words',
    content: { target: 'unit' },
    scope: 'task',
  });
  expect(answers[1]).toMatchObject({ requestId, outcome: 'declined' });
  expect(call('answer', answerArgs('guessed_1'))).rejects.toThrow('Unknown ID');
  expect(call('answer', answerArgs('msg_x', { text: 'yes' }))).rejects.toThrow('unavailable');
  expect(call('status', statusArgs('missing'))).rejects.toThrow('Unknown ID');
  const pages: number[] = [];
  const withMcp = new Map<string, (input: JsonValue) => Promise<JsonValue>>();
  registerAgentTools({
    registry: { register: ({ name }, handler) => withMcp.set(name, handler) },
    agents: s.agents,
    prompt: taskText,
    answer: (value) => Promise.resolve(value),
    mcp: {
      open: (offset) => {
        pages.push(offset);
        return { tasks: [], nextOffset: null };
      },
      read: () => ({ status: 'unavailable' }),
    },
  });
  expect(await withMcp.get('status')!(statusArgs(null, { offset: 7 }))).toMatchObject({
    mcp: { tasks: [], nextOffset: null },
  });
  expect(pages).toEqual([7]);
  expect(() => call('agent_cancel', null)).toThrow();
  s.close();
});

test('service fences stale events, handles backend failure, steering and uncertain cancellation', async () => {
  let listener: (event: import('@ovh/core/contracts').AgentEvent) => void = () => {};
  const backend: AgentBackend = {
    backendGen: 1,
    capabilities: {
      steer: true,
      cancel: true,
      permissions: true,
      inputRequests: true,
      recovery: 'lost',
      protocolRevision: 'test',
    },
    listAgents: () => [agentId],
    startAgent: () => Promise.resolve(),
    attach: () => Promise.resolve(),
    subscribe: (value) => {
      listener = value;
      return () => {};
    },
    submit: (input) =>
      Promise.resolve({
        state: 'accepted',
        taskId: input.taskId,
        startState: 'confirmed',
        backendSessionId: 'test-backend',
      }),
    status: () => 'running',
    result: (taskId) => ({ taskId, state: 'running', output: 'verified' }),
    cancel: () => Promise.reject(new Error('timeout')),
    steer: () => Promise.resolve(),
    answerRequest: () => Promise.resolve(),
    close: () => {},
  };
  const s = setup(backend, () => Promise.resolve());
  await s.agents.start('worker');
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
  await flush();
  await s.agents.fetchResult(accepted.taskId);
  await s.agents.steer(accepted.taskId, taskText('new'));
  expect(s.store.conversations.history(s.session.id).at(-1)).toMatchObject({
    taskId: accepted.taskId,
    toolEvent: { kind: 'agent_call', source: 'worker', tool: 'agent_steer', detail: 'new' },
  });
  const event = { type: 'progress' as const, agentId, taskId: accepted.taskId, backendGen: 1 };
  listener({ ...event, backendGen: 0 });
  listener({ ...event, agentId: parseId('agt', 'agt_' + '7'.repeat(26)) });
  // Valid backend but a task from another backend is also ignored.
  const other = parseId('task', s.ids.next('task'));
  s.store.putRecord({
    id: other,
    sessionId: s.session.id,
    state: 'running',
    conversationId: s.session.conversationId,
    data: { agent: 'other', title: 'Other task', agentId: 'other' },
  });
  listener({ ...event, taskId: other });
  listener(event);
  await s.agents.cancel(accepted.taskId);
  expect(s.agents.result(accepted.taskId).state).toBe('unknown');
  listener({ ...event, type: 'failed' });
  expect(s.agents.result(accepted.taskId).state).toBe('failed');
  s.agents.close();
  listener(event);
  s.inputs.close();
  s.store.close();
});
test('closing during connect prevents dispatch and cancellation before dispatch prevents execution', async () => {
  for (const action of ['close', 'cancel']) {
    let release: () => void = () => {};
    const connecting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = setup(undefined, () => connecting);
    const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
    if (action === 'close') s.agents.close();
    else await s.agents.cancel(accepted.taskId);
    release();
    await flush();
    await flush();
    expect(s.script.channels).toEqual([]);
    if (action === 'cancel') expect(s.agents.result(accepted.taskId).state).toBe('cancelled');
    s.inputs.close();
    s.store.close();
  }
});

test('status and result retain acceptance while connecting and terminal facts remain stable', async () => {
  let release: () => void = () => {};
  const connecting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const s = setup(undefined, () => connecting);
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
  expect((await s.agents.status(accepted.taskId)).state).toBe('starting');
  expect((await s.agents.fetchResult(accepted.taskId)).state).toBe('starting');
  s.agents.close();
  release();
  await flush();
  s.inputs.close();
  s.store.close();
  const done = setup();
  const task = await running(done);
  await done.script.finish();
  expect((await done.agents.status(task.taskId)).state).toBe('completed');
  done.close();
});

function delayedReads() {
  const script = scriptedAgent();
  let release: (state: import('@ovh/core/contracts').AgentStatus) => void = () => {};
  const status = new Promise<import('@ovh/core/contracts').AgentStatus>((resolve) => {
    release = resolve;
  });
  let resultWait: Promise<import('@ovh/core/contracts').AgentResult> | undefined;
  const backend: AgentBackend = {
    get backendGen() {
      return script.backend.backendGen;
    },
    capabilities: script.backend.capabilities,
    listAgents: () => script.backend.listAgents(),
    startAgent: (input) => script.backend.startAgent(input),
    attach: (id, ref) => script.backend.attach(id, ref),
    subscribe: (listener) => script.backend.subscribe(listener),
    submit: (input) => script.backend.submit(input),
    status: () => status,
    result: (id) => resultWait ?? script.backend.result(id),
    cancel: (id) => script.backend.cancel(id),
    steer: (id, prompt) => script.backend.steer(id, prompt),
    answerRequest: (answer) => script.backend.answerRequest(answer),
    close: () => script.backend.close(),
  };
  const service = setup(backend, () =>
    script.backend.startAgent({
      agentId,
      cwd: '/test',
      command: 'fake',
      args: [],
      rules: [],
      skills: [],
      mcpServers: [],
    }),
  );
  return {
    script,
    service,
    release,
    delayResult: (wait: Promise<import('@ovh/core/contracts').AgentResult>) => {
      resultWait = wait;
    },
  };
}
test('a status response cannot overwrite completion or loss received while that read was pending', async () => {
  for (const action of ['complete', 'close']) {
    const { script, service: s, release } = delayedReads();
    await s.agents.start('worker');
    const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
    await flush();
    const reading = s.agents.status(accepted.taskId);
    script.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Final result' },
    });
    if (action === 'complete') await script.finish();
    else s.close();
    release('running');
    expect((await reading).state).toBe(action === 'complete' ? 'completed' : 'unknown');
    if (action === 'complete') {
      expect(s.agents.result(accepted.taskId).output).toBe('Final result');
      s.close();
    }
  }
});
test('late result reads preserve an observed completion when the runtime closes', async () => {
  const { script, service: s, delayResult } = delayedReads();
  await s.agents.start('worker');
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
  await flush();
  script.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Final result' },
  });
  await script.finish();
  let release: (result: import('@ovh/core/contracts').AgentResult) => void = () => {};
  delayResult(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const reading = s.agents.fetchResult(accepted.taskId);
  s.close();
  release({ taskId: accepted.taskId, state: 'running', output: 'stale' });
  expect(await reading).toMatchObject({ state: 'completed', output: 'Final result' });
});

test('an explicit new submission restarts an agent after active or idle process loss', async () => {
  for (const phase of ['active', 'idle']) {
    const s = setup();
    const first = await running(s);
    if (phase === 'idle') await s.script.finish();
    s.script.channels[0]!.events.lost();
    await flush();
    const second = s.agents.submit('worker', taskText('A new task'), 'fresh');
    await flush();
    expect(s.script.channels.length).toBe(2);
    await s.agents.start('worker');
    await flush();
    expect(s.agents.result(first.taskId).state).toBe(phase === 'active' ? 'unknown' : 'completed');
    expect(s.agents.result(second.taskId).state).toBe('running');
    expect(first.taskId).not.toBe(second.taskId);
    s.close();
  }
});
test('pending input and requested cancellation survive reads and late events, and terminal state is final', async () => {
  const { ExternalAgent } = await import('@ovh/agents');
  const answers: JsonValue[] = [];
  let observed = 'running';
  const backend = new ExternalAgent({
    agentId,
    scheduler: { after: () => () => {} },
    operations: {
      submit: 'submit',
      status: 'status',
      result: 'result',
      cancel: 'cancel',
      answer: 'answer',
    },
    call: {
      invoke: (name, input) => {
        if (name === 'answer') answers.push(input);
        return Promise.resolve({ state: name === 'submit' ? 'accepted' : observed, output: '' });
      },
    },
  });
  const s = setup(backend, () => backend.attach(agentId, 'external'));
  await s.agents.start('worker');
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'one');
  await flush();
  const requestId = parseId('req', s.ids.next('req'));
  const request = {
    requestId,
    source: 'external',
    correlationId: 'question',
    kind: 'input' as const,
    question: 'Which tests?',
    options: [],
    details: {},
    expiresAt: '2026-12-10T12:05:00Z',
    taskId: accepted.taskId,
    backendGen: 1,
  };
  const event = { agentId, taskId: accepted.taskId, backendGen: 1 };
  backend.accept({ ...event, type: 'request', request });
  expect((await s.agents.status(accepted.taskId)).state).toBe('waiting_input');
  expect((await s.agents.fetchResult(accepted.taskId)).state).toBe('waiting_input');
  await s.agents.cancel(accepted.taskId);
  expect(s.inputs.list()).toEqual([]);
  expect(s.inputs.answer({ requestId, outcome: 'answered', text: 'unit' })).rejects.toThrow(
    'expired',
  );
  backend.accept({ ...event, type: 'progress', output: 'late' });
  expect(s.agents.result(accepted.taskId).state).toBe('cancel_requested');
  const late = { ...request, requestId: parseId('req', s.ids.next('req')) };
  backend.accept({ ...event, type: 'request', request: late });
  await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('cancel_requested');
  expect(s.inputs.list()).toEqual([]);
  expect(answers).toHaveLength(1);
  expect((await s.agents.status(accepted.taskId)).state).toBe('cancel_requested');
  backend.accept({ ...event, type: 'completed', state: 'cancelled', output: 'Stopped' });
  for (const type of ['progress', 'request', 'lost'] as const)
    backend.accept({ ...event, type, request: late, output: 'stale' });
  expect(s.agents.result(accepted.taskId)).toMatchObject({ state: 'cancelled', output: 'Stopped' });
  const second = s.agents.submit('worker', taskText('Another task'), 'second');
  await flush();
  await flush();
  const lastRequest = {
    ...request,
    taskId: second.taskId,
    requestId: parseId('req', s.ids.next('req')),
  };
  backend.accept({ ...event, taskId: second.taskId, type: 'request', request: lastRequest });
  observed = 'completed';
  expect((await s.agents.status(second.taskId)).state).toBe('completed');
  expect(s.inputs.list()).toEqual([]);
  s.close();
});

test('answering one of several backend permissions keeps the remaining input pending', async () => {
  const s = setup();
  const { taskId } = await running(s);
  const options = [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }];
  for (const id of [901, 902])
    s.script.request(
      'session/request_permission',
      { toolCall: { title: 'Run tests' }, options },
      id,
    );
  const requests = s.inputs.list();
  await s.inputs.answer({
    requestId: requests[0]!.requestId,
    outcome: 'answered',
    optionId: 'allow',
  });
  expect(s.agents.result(taskId).state).toBe('waiting_input');
  expect(s.script.backend.status(taskId)).toBe('waiting_input');
  await s.inputs.answer({
    requestId: requests[1]!.requestId,
    outcome: 'answered',
    optionId: 'allow',
  });
  expect(s.agents.result(taskId).state).toBe('running');
  s.close();
});

test('an agent permission with external details.messageId still expires on runtime reconstruction', async () => {
  const s = setup();
  await running(s);
  s.script.request('session/request_permission', {
    toolCall: {
      toolCallId: 'send-message',
      title: 'Send a message',
      messageId: 'external-message-id',
    },
    options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
  });
  const request = s.inputs.list()[0]!;
  expect(request.details).toMatchObject({ messageId: 'external-message-id' });
  const restored = new AgentTasks({
    store: s.store,
    sessionId: s.session.id,
    clock,
    ids: s.ids,
    inputs: s.inputs,
    attention: s.attention,
    scheduler: s.script.timer.scheduler,
    startFailure: 'The start could not be confirmed.',
    cancellation: {
      question: 'Cancel {title} on {agent}?',
      confirm: 'Cancel',
      decline: 'Continue',
    },
    silenceNotice: '{agent} has sent no events for {minutes} minutes. Should I cancel it?',
  });
  expect(s.store.record(request.requestId)?.state).toBe('expired');
  restored.close();
  s.close();
});

test('recorded ACP activity reaches voice status, REST, MCP and the session report', async () => {
  const s = setup();
  try {
    const { taskId } = await running(s);
    // These are excerpts of upstream free scenario recordings, pinned in acp-acceptance.md.
    for (const update of claudeTask.slice(0, 3)) s.script.update(update);
    for (const update of claudePlan) s.script.update(update);
    s.script.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'search',
      title: 'Search sources',
      kind: 'search',
      status: 'in_progress',
    });
    const handlers = new Map<string, (input: JsonValue) => JsonValue | Promise<JsonValue>>();
    registerAgentTools({
      registry: {
        register: (definition, handler) => {
          handlers.set(definition.name, handler);
        },
      },
      agents: s.agents,
      answer: (answer) => Promise.resolve(answer),
      prompt: taskText,
    });
    const voice = await handlers.get('status')!(statusArgs(taskId));
    expect(voice).toMatchObject({
      activity: {
        freshness: 'current',
        subagents: [{ title: 'Explore code', status: 'pending' }],
        toolCalls: expect.arrayContaining([
          {
            toolCallId: 'search',
            title: 'Search sources',
            kind: 'search',
            status: 'in_progress',
            isSubagent: false,
          },
        ]) as unknown,
        plan: expect.arrayContaining([
          { content: 'Writing tests', status: 'in_progress', priority: 'medium' },
        ]) as unknown,
      },
    });
    const tokens = new Tokens(s.db, { hash: (text) => text }, s.ids);
    tokens.register('x'.repeat(32), 'reader');
    const config = effectiveConfig([], false);
    const route = api({
      resolveLive: () => ({ transport: 'websocket' }),
      store: s.store,
      tokens,
      config,
      sessionId: s.session.id,
      origins: new Set(['http://localhost']),
      openapi: {},
    });
    const response = await route(
      new Request('http://localhost/v1/session', {
        headers: { host: 'localhost' },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      tasks: [{ data: { activity: (voice as { activity: JsonValue }).activity } }],
    });
    const messages = new Messages({
      store: s.store,
      sessionId: s.session.id,
      clock,
      ids: s.ids,
      scheduler: s.script.timer.scheduler,
      inputs: s.inputs,
      attention: s.attention,
    });
    const mcp = new McpDispatch(messages, (id, principal) => s.agents.statusFor(id, principal));
    const context = {
      sender: 'worker',
      backend: 'worker',
      key: '',
      signal: new AbortController().signal,
      access: { owner: '', submit: false, loopback: true } as const,
    };
    expect(await mcp.call('tools/list', {}, context)).toMatchObject({
      tools: expect.arrayContaining([
        expect.objectContaining({ name: 'agent_status' }) as unknown,
      ]) as unknown,
    });
    const { canSteer, ...paged } = voice as { [key: string]: JsonValue };
    const sharedStatus = Object.fromEntries(
      Object.entries(paged).filter(([key]) => key !== 'total' && key !== 'nextOffset'),
    );
    expect(canSteer).toBe(false);
    expect(
      await mcp.call(
        'tools/call',
        { name: 'agent_status', arguments: { task_id: taskId } },
        context,
      ),
    ).toMatchObject({ structuredContent: sharedStatus });
    for (const args of [null, [], {}, { task_id: 7 }, { task_id: taskId, extra: true }]) {
      expect(
        mcp.call('tools/call', { name: 'agent_status', arguments: args }, context),
      ).rejects.toThrow('task_id required');
    }
    expect(
      mcp.call('tools/call', { name: 'agent_status', arguments: { task_id: 'invalid' } }, context),
    ).rejects.toThrow();
    const report = sessionReport(s.store.events(0), config.values.profile);
    expect(report.agentActivity).toMatchObject([
      { taskId, activity: (voice as { activity: JsonValue }).activity },
    ]);
    expect(formatReport(report)).toContain('Explore code');
    messages.close();
    await s.script.finish();
    expect(s.agents.result(taskId).activity?.freshness).toBe('historical');
  } finally {
    s.close();
  }
});

test('1000 metadata updates produce bounded task journal writes and flush the last title on completion', async () => {
  const s = setup();
  try {
    const { taskId } = await running(s);
    s.script.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'tool',
      title: 'Start',
      status: 'in_progress',
    });
    const before = s.store.events(0).length;
    for (let i = 0; i < 1000; i++)
      s.script.update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool',
        title: `Title ${i}`,
        rawOutput: 'never persist',
        content: [],
      });
    expect(s.store.events(0).length - before).toBe(0);
    s.script.timer.fireAfter(500);
    expect(s.store.events(0).length - before).toBe(1);
    s.script.update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed' });
    expect(s.store.events(0).length - before).toBe(2);
    s.script.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool',
      title: 'Final title',
    });
    await s.script.finish();
    const completion = s.store.events(0).slice(before);
    expect(
      completion.filter(({ type }) => !['conversation.transcript', 'inbox.changed'].includes(type)),
    ).toHaveLength(4);
    expect(completion.filter(({ type }) => type === 'inbox.changed')).toMatchObject([{ data: {} }]);
    expect(completion.filter(({ type }) => type === 'conversation.transcript')).toMatchObject([
      { data: { taskId, toolEvent: { kind: 'agent_result', state: 'completed' } } },
    ]);
    expect(s.agents.result(taskId).activity?.toolCalls[0]?.title).toBe('Final title');
    expect(JSON.stringify(s.store.events(0))).not.toContain('never persist');
  } finally {
    s.close();
  }
});

test('voice status is compact and active-first while canonical records and MCP retain full activity', async () => {
  const s = setup();
  try {
    const { taskId } = await running(s);
    for (let i = 0; i < 20; i++)
      s.script.update({
        sessionUpdate: 'tool_call',
        toolCallId: `child-${i}`,
        name: 'Task',
        title: `Task ${i}` + 'x'.repeat(150),
        status: i < 10 ? 'completed' : 'in_progress',
      });
    s.script.update({
      sessionUpdate: 'plan',
      entries: Array.from({ length: 20 }, (_, i) => ({
        content: `Step ${i}`,
        priority: 'medium',
        status: i < 10 ? 'completed' : 'pending',
      })),
    });
    s.script.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'result'.repeat(40000) + 'a😀z' },
    });
    const handlers = new Map<string, (input: JsonValue) => JsonValue | Promise<JsonValue>>();
    registerAgentTools({
      registry: {
        register: (definition, handler) => {
          handlers.set(definition.name, handler);
        },
      },
      agents: s.agents,
      answer: (answer) => Promise.resolve(answer),
      prompt: taskText,
    });
    {
      const compact = (await handlers.get('status')!(statusArgs(taskId))) as unknown as {
        output: string;
        outputTruncated: boolean;
        activity: import('@ovh/core/contracts').AgentActivity;
      };
      expect(compact.output).toHaveLength(16000);
      expect(compact.outputTruncated).toBe(true);
      expect(compact.activity.truncated).toBe(true);
      expect(compact.activity.toolCalls).toHaveLength(8);
      expect(
        compact.activity.toolCalls.every(
          (call) => call.status === 'in_progress' && call.title.length <= 120,
        ),
      ).toBe(true);
      expect(compact.activity.subagents).toHaveLength(8);
      expect(compact.activity.subagents.every((child) => child.status === 'running')).toBe(true);
      expect(compact.activity.plan).toHaveLength(8);
      expect(compact.activity.plan.every((step) => step.status === 'pending')).toBe(true);
    }
    expect(s.agents.result(taskId).activity?.toolCalls).toHaveLength(20);
    expect(s.agents.result(taskId).activity?.plan).toHaveLength(20);
    expect(s.agents.result(taskId).output).toHaveLength(240004);
    let offset: number | null = 0;
    let restoredReport = '';
    do {
      const page = (await handlers.get('status')!(statusArgs(taskId, { offset }))) as {
        output: string;
        total: number;
        nextOffset: number | null;
      };
      expect(page.total).toBe(240004);
      expect(page.output.length).toBeLessThanOrEqual(16000);
      restoredReport += page.output;
      offset = page.nextOffset;
    } while (offset !== null);
    expect(restoredReport).toBe('result'.repeat(40000) + 'a😀z');
    const emoji = (await handlers.get('status')!(
      statusArgs(taskId, { offset: 240000, length: 2 }),
    )) as { output: string; nextOffset: number };
    expect(emoji).toMatchObject({ output: 'a', nextOffset: 240001 });
    const aligned = (await handlers.get('status')!(
      statusArgs(taskId, { offset: 240002, length: 2 }),
    )) as { output: string; nextOffset: number };
    expect(aligned).toMatchObject({ output: '😀', nextOffset: 240003 });
    const single = (await handlers.get('status')!(
      statusArgs(taskId, { offset: 240001, length: 1 }),
    )) as { output: string; nextOffset: number };
    expect(single).toMatchObject({ output: '😀', nextOffset: 240003 });
    const short = (await handlers.get('status')!(
      statusArgs(taskId, { offset: 240004, length: 10 }),
    )) as { output: string; nextOffset: number | null };
    expect(short).toMatchObject({ output: '', nextOffset: null });
    const messages = new Messages({
      store: s.store,
      sessionId: s.session.id,
      clock,
      ids: s.ids,
      scheduler: s.script.timer.scheduler,
      inputs: s.inputs,
      attention: s.attention,
    });
    const mcp = new McpDispatch(messages, (id, principal) => s.agents.statusFor(id, principal));
    const context = {
      sender: 'worker',
      backend: 'worker',
      key: '',
      signal: new AbortController().signal,
      access: { owner: '', submit: false, loopback: true } as const,
    };
    const full = (await mcp.call(
      'tools/call',
      { name: 'agent_status', arguments: { task_id: taskId } },
      context,
    )) as { structuredContent: import('@ovh/core/contracts').AgentResult };
    expect(full.structuredContent.output).toBe(restoredReport);
    expect(full.structuredContent.outputTruncated).toBe(false);
    expect(full.structuredContent.activity?.toolCalls).toHaveLength(20);
    expect(
      mcp.call(
        'tools/call',
        { name: 'agent_status', arguments: { task_id: taskId } },
        { ...context, sender: 'other', backend: 'other' },
      ),
    ).rejects.toThrow('Task not found');
    messages.close();
    // Reconstruct from the existing database without a surviving backend connection.
    const restored = new AgentTasks({
      scheduler: s.script.timer.scheduler,
      startFailure: 'Start unknown',
      store: s.store,
      sessionId: s.session.id,
      clock,
      ids: s.ids,
      inputs: s.inputs,
      attention: s.attention,
    });
    expect(restored.result(taskId)).toMatchObject({
      state: 'unknown',
      activity: { freshness: 'unknown' },
    });
    restored.close();
  } finally {
    s.close();
  }
});

function startDelivery(s: ReturnType<typeof setup>) {
  const messages = new Messages({
    store: s.store,
    sessionId: s.session.id,
    clock,
    ids: s.ids,
    scheduler: s.script.timer.scheduler,
    inputs: s.inputs,
    attention: s.attention,
  });
  const delivery = new MessageDelivery(messages);
  s.attention.bindDelivery(delivery);
  return {
    messages,
    delivery,
    close: () => {
      delivery.close();
      messages.close();
      s.close();
    },
  };
}

test('confirmed ACP start stores the actual session reference and produces no separate spoken success', async () => {
  const s = setup(),
    d = startDelivery(s);
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'start');
  expect(accepted.startState).toBe('starting');
  expect(s.agents.result(accepted.taskId).state).toBe('starting');
  expect(s.store.snapshot(s.session.id).tasks[0]?.state).toBe('starting');
  expect(d.delivery.take('pause')).toBeUndefined();
  for (let pass = 0; pass < 5; pass++) await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('running');
  expect(s.store.record(accepted.taskId)?.data).toMatchObject({
    backendSessionId: 'backend-session',
    startState: 'confirmed',
    noticePending: false,
  });
  expect(s.signals).toEqual([]);
  expect(d.delivery.take('pause')).toBeUndefined();
  d.close();
});

test('invalid ACP session IDs never dispatch a prompt or create a start success, and announce the failure', async () => {
  for (const created of [
    {},
    { sessionId: '' },
    { sessionId: ' \t\n' },
    { sessionId: 7 },
    { sessionId: null },
  ]) {
    const script = scriptedAgent({ created });
    const s = setup(script.backend, () =>
        script.backend.startAgent({
          agentId,
          cwd: '/test',
          command: 'fake',
          args: [],
          rules: [],
          skills: [],
          mcpServers: [],
        }),
      ),
      d = startDelivery(s);
    const accepted = s.agents.submit('worker', taskText('Run tests'), 'bad-id');
    for (let pass = 0; pass < 8; pass++) await flush();
    expect(s.agents.result(accepted.taskId).state).toBe('failed');
    expect(script.channels[0]!.sent.some((call) => call['method'] === 'session/prompt')).toBe(
      false,
    );
    expect(script.channels[0]!.closed).toBe(true);
    expect(d.delivery.take('pause')?.envelope.text).toContain('The start could not be confirmed.');
    expect(s.store.record(accepted.taskId)?.data).not.toHaveProperty('backendSessionId');
    d.close();
  }
});

test('a silent session/new times out without success and a late ID never dispatches that task', async () => {
  const script = scriptedAgent({ silentNew: true });
  const s = setup(script.backend, () =>
      script.backend.startAgent({
        agentId,
        cwd: '/test',
        command: 'fake',
        args: [],
        rules: [],
        skills: [],
        mcpServers: [],
      }),
    ),
    d = startDelivery(s);
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'silent');
  for (let pass = 0; pass < 5; pass++) await flush();
  expect(script.channels[0]!.sent.at(-1)?.['method']).toBe('session/new');
  expect(s.agents.result(accepted.taskId).state).toBe('starting');
  s.script.timer.fire();
  expect(s.agents.result(accepted.taskId).state).toBe('failed');
  expect(d.delivery.take('pause')?.envelope.text).toContain('The start could not be confirmed.');
  const request = script.channels[0]!.sent.at(-1)!;
  script.receive({ id: request['id'], result: { sessionId: 'late-session' } });
  for (let pass = 0; pass < 5; pass++) await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('failed');
  expect(script.channels[0]!.sent.some((call) => call['method'] === 'session/prompt')).toBe(false);
  d.close();
});

test('external acceptance without an ID stays unconfirmed and quiet, even when status claims running', async () => {
  const { ExternalAgent } = await import('@ovh/agents');
  let calls = 0;
  const backend = new ExternalAgent({
    agentId,
    scheduler: { after: () => () => {} },
    operations: { submit: 'submit', status: 'status', result: 'result' },
    call: {
      invoke: (name) => {
        calls++;
        return Promise.resolve({ state: name === 'submit' ? 'accepted' : 'running', output: '' });
      },
    },
  });
  const s = setup(backend, () => backend.attach(agentId, 'external')),
    d = startDelivery(s);
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'opaque');
  for (let pass = 0; pass < 5; pass++) await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('accepted');
  expect((await s.agents.status(accepted.taskId)).state).toBe('accepted');
  backend.accept({ type: 'progress', agentId, taskId: accepted.taskId, backendGen: 1 });
  expect(s.agents.result(accepted.taskId).state).toBe('accepted');
  s.script.timer.fire();
  expect(d.delivery.take('pause')).toBeUndefined();
  expect(s.signals).toEqual([]);
  expect(s.store.record(accepted.taskId)?.data).toMatchObject({ startState: 'unconfirmed' });
  s.agents.submit('worker', taskText('Run tests'), 'opaque');
  expect(calls).toBe(3);
  d.close();
});

test('external session confirmation requires the attached ID, with failure only for invalid replies or missing acceptance', async () => {
  const { ExternalAgent } = await import('@ovh/agents');
  for (const mode of ['confirmed', 'wrong', 'blank', 'invalid', 'timeout', 'error'] as const) {
    let resolve: (value: JsonValue) => void = () => {};
    const backend = new ExternalAgent({
      agentId,
      scheduler: { after: () => () => {} },
      operations: { submit: 'submit' },
      call: {
        invoke: () =>
          mode === 'timeout'
            ? new Promise<JsonValue>((done) => {
                resolve = done;
              })
            : mode === 'error'
              ? Promise.reject(new Error('submit failed'))
              : Promise.resolve({
                  state: 'accepted',
                  sessionId:
                    mode === 'confirmed'
                      ? 'external'
                      : mode === 'wrong'
                        ? 'other'
                        : mode === 'blank'
                          ? ' '
                          : 7,
                }),
      },
    });
    const s = setup(backend, () => backend.attach(agentId, 'external')),
      d = startDelivery(s);
    const accepted = s.agents.submit('worker', taskText('Run tests'), 'external');
    for (let pass = 0; pass < 5; pass++) await flush();
    if (mode === 'timeout') {
      expect(s.agents.result(accepted.taskId).state).toBe('starting');
      s.script.timer.fire();
      resolve({ state: 'accepted', sessionId: 'external' });
      for (let pass = 0; pass < 5; pass++) await flush();
    }
    expect(s.agents.result(accepted.taskId).state).toBe(
      mode === 'confirmed' ? 'running' : 'unknown',
    );
    const item = d.delivery.take('pause');
    if (mode === 'confirmed') {
      expect(item).toBeUndefined();
      expect(s.store.record(accepted.taskId)?.data).toMatchObject({ backendSessionId: 'external' });
    } else expect(item?.envelope.text).toContain('The start could not be confirmed.');
    d.close();
  }
});

test('the complete confirmation path has a 30-second default deadline and restart never retries a starting task', () => {
  const time = virtualTime();
  const s = setup(undefined, () => new Promise(() => {}), time.scheduler);
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'deadline');
  time.advance(29_999);
  expect(s.agents.result(accepted.taskId).state).toBe('starting');
  time.advance(1);
  expect(s.agents.result(accepted.taskId).state).toBe('failed');
  expect(s.signals).toEqual(['pause']);
  s.close();
  expect(time.pending).toBe(0);

  const recovery = setup(undefined, () => new Promise(() => {}));
  const original = recovery.agents.submit('worker', taskText('Run tests'), 'restart');
  recovery.agents.close();
  const restored = new AgentTasks({
    store: recovery.store,
    sessionId: recovery.session.id,
    clock,
    ids: recovery.ids,
    inputs: recovery.inputs,
    attention: recovery.attention,
    scheduler: recovery.script.timer.scheduler,
    startFailure: 'The start could not be confirmed.',
    cancellation: {
      question: 'Cancel {title} on {agent}?',
      confirm: 'Cancel',
      decline: 'Continue',
    },
    silenceNotice: '{agent} has sent no events for {minutes} minutes. Should I cancel it?',
  });
  expect(restored.result(original.taskId).state).toBe('unknown');
  expect(recovery.script.channels).toEqual([]);
  restored.close();
  recovery.close();
});

test('a backend generation change during pending submit ends starting as unknown and announces failure once', async () => {
  const { FakeAgent } = await import('@ovh/agents');
  const fake = new FakeAgent(agentId);
  let generation = 1;
  let resolve: (value: AgentAcceptance) => void = () => {};
  const backend: AgentBackend = {
    get backendGen() {
      return generation;
    },
    capabilities: fake.capabilities,
    listAgents: () => fake.listAgents(),
    startAgent: (input) => fake.startAgent(input),
    attach: (id, ref) => fake.attach(id, ref),
    subscribe: (listener) => fake.subscribe(listener),
    submit: () =>
      new Promise<AgentAcceptance>((done) => {
        resolve = done;
      }),
    status: (id) => fake.status(id),
    result: (id) => fake.result(id),
    cancel: (id) => fake.cancel(id),
    steer: (id, prompt) => fake.steer(id, prompt),
    answerRequest: (answer) => fake.answerRequest(answer),
    close: () => fake.close(),
  };
  const s = setup(backend, () => Promise.resolve()),
    d = startDelivery(s);
  const accepted = s.agents.submit('worker', taskText('Run tests'), 'generation');
  for (let pass = 0; pass < 5; pass++) await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('starting');
  generation++;
  resolve({
    taskId: accepted.taskId,
    state: 'accepted',
    startState: 'confirmed',
    backendSessionId: 'old-session',
  });
  for (let pass = 0; pass < 5; pass++) await flush();
  expect(s.agents.result(accepted.taskId).state).toBe('unknown');
  expect(s.signals).toEqual(['pause']);
  expect(s.script.timer.jobs.size).toBe(0);
  expect(d.delivery.take('pause')?.envelope.text).toContain('The start could not be confirmed.');
  expect(s.store.record(accepted.taskId)?.data).not.toHaveProperty('backendSessionId');
  d.close();
  expect(s.script.timer.jobs.size).toBe(0);
});

test('ACP silence is observable once without changing running state, and later progress clears it', async () => {
  const time = virtualTime();
  const script = scriptedAgent(time);
  const s = setup(
    script.backend,
    () =>
      script.backend.startAgent({
        agentId,
        cwd: '/test',
        command: 'fake',
        args: [],
        rules: [],
        skills: [],
        mcpServers: [],
      }),
    time.scheduler,
  );
  const handlers = new Map<string, (input: JsonValue) => Promise<JsonValue>>();
  registerAgentTools({
    registry: {
      register: (definition, handler) => {
        handlers.set(definition.name, handler);
      },
    },
    agents: s.agents,
    answer: (answer) => s.inputs.answer(answer),
    prompt: taskText,
  });
  const accepted = await running(s);
  s.signals.length = 0;
  time.advance(7_200_000);
  expect(s.agents.result(accepted.taskId)).toMatchObject({
    state: 'running',
    silenceMs: 7_200_000,
  });
  expect(s.store.record(accepted.taskId)?.data).toMatchObject({
    noticePending: true,
    silenceNotice: 'worker has sent no events for 120 minutes. Should I cancel it?',
  });
  expect(s.signals).toEqual(['pause']);
  expect(await handlers.get('status')!(statusArgs(accepted.taskId))).toMatchObject({
    silenceMs: 7_200_000,
  });
  expect((await s.agents.status(accepted.taskId)).silenceMs).toBe(7_200_000);
  expect((await s.agents.fetchResult(accepted.taskId)).silenceMs).toBe(7_200_000);
  time.advance(7_200_000);
  expect(s.signals).toEqual(['pause']);
  script.update({ sessionUpdate: 'plan', entries: [] });
  expect(s.agents.result(accepted.taskId).silenceMs).toBeUndefined();
  expect(s.store.record(accepted.taskId)?.data).toMatchObject({ noticePending: false });
  await script.finish();
  expect(s.agents.result(accepted.taskId).state).toBe('completed');
  s.close();
});

test('pool tasks wait beyond the start deadline, expose queue state and confirm each real session', async () => {
  const p = poolPeer({ maxConcurrentTasks: 1, queueLimit: 1 });
  const s = setup(p.backend, p.connect, p.timer.scheduler);
  try {
    const first = s.agents.submit('worker', taskText('First'), 'first');
    await p.settle();
    const second = s.agents.submit('worker', taskText('Second'), 'second');
    await p.settle();
    expect(s.agents.result(first.taskId).state).toBe('running');
    expect(s.agents.result(second.taskId)).toMatchObject({
      state: 'queued',
      taskGeneration: 2,
      statusNotice: '',
    });
    expect(s.store.snapshot(s.session.id).tasks).toHaveLength(2);
    p.timer.fireAfter(30_000);
    await p.settle();
    expect((await s.agents.status(second.taskId)).state).toBe('queued');
    expect((await s.agents.fetchResult(second.taskId)).state).toBe('queued');
    const overflow = s.agents.submit('worker', taskText('Overflow'), 'overflow');
    await p.settle();
    expect(
      (await s.agents.tasks()).tasks.find((task) => task.taskId === overflow.taskId),
    ).toMatchObject({ state: 'failed', rejectionCode: 'queue_capacity' });
    await p.finish(0);
    expect(s.agents.result(second.taskId).state).toBe('running');
    expect(s.store.record(second.taskId)?.data).toMatchObject({
      startState: 'confirmed',
      backendSessionId: 'session-1',
      taskGeneration: 2,
    });
    p.channels[1]!.events.lost();
    await p.settle();
    const third = s.agents.submit('worker', taskText('Third'), 'third');
    await p.settle();
    expect(s.agents.result(third.taskId).state).toBe('running');
    expect(p.backend.backendGen).toBe(1);
    expect(p.channels).toHaveLength(3);
  } finally {
    s.close();
  }
});

test('pool queued cancellation is terminal without process dispatch', async () => {
  const p = poolPeer({ maxConcurrentTasks: 1 });
  const s = setup(p.backend, p.connect);
  try {
    s.agents.submit('worker', taskText('First'), 'first');
    await p.settle();
    const second = s.agents.submit('worker', taskText('Second'), 'second');
    await p.settle();
    await s.agents.cancel(second.taskId);
    expect(s.agents.result(second.taskId).state).toBe('cancelled');
    await p.finish(0);
    expect(p.channels).toHaveLength(1);
  } finally {
    s.close();
  }
});

test('builtin context metrics survive progress, status, result and durable completion', async () => {
  const { builtinHarness, turns } = await import('../builtin-helper');
  let calls = 0;
  const h = builtinHarness({
    model: {
      capabilities: () => Promise.resolve({ contextWindowTokens: 10000 }),
      turn: () =>
        Promise.resolve({
          text: 'Measured',
          finish: ++calls === 1 ? 'tools' : 'stop',
          toolCalls: calls === 1 ? [{ name: 'effect', input: {} }] : [],
          inputTokens: 100,
          outputTokens: 20,
          tokens: 120,
        }),
    },
  });
  const s = setup();
  try {
    s.agents.register('builtin', h.submission.agentId, h.backend, () => Promise.resolve());
    await s.agents.start('builtin');
    const accepted = s.agents.submit('builtin', taskText('Measured work'), 'measured');
    await turns(120);
    const result = s.agents.result(accepted.taskId);
    expect(result).toMatchObject({
      state: 'completed',
      output: 'Measured',
      usage: {
        contextWindowTokens: 10000,
        inputTokens: 100,
        outputTokens: 20,
        contextUsageRatio: 0.012,
        totalTokens: 240,
        prunedOutputs: 0,
        compactions: 0,
      },
    });
    const handlers = new Map<string, (input: JsonValue) => Promise<JsonValue>>();
    registerAgentTools({
      registry: {
        register: (definition, handler) => {
          handlers.set(definition.name, handler);
        },
      },
      agents: s.agents,
      answer: (value) => Promise.resolve(value),
      prompt: taskText,
    });
    expect(await handlers.get('status')!(statusArgs(accepted.taskId))).toMatchObject({
      usage: result.usage,
    });
    expect(await handlers.get('status')!(statusArgs(null))).toMatchObject({
      tasks: [{ usage: result.usage }],
    });
    expect(await s.agents.status(accepted.taskId)).toEqual(result);
    expect(await s.agents.fetchResult(accepted.taskId)).toEqual(result);
    expect(s.store.record(accepted.taskId)?.data).toMatchObject({ usage: result.usage });
    s.agents.close();
    expect(s.agents.result(accepted.taskId)).toEqual(result);
  } finally {
    s.close();
    h.close();
  }
});

for (const [firstTool, remoteStatus, remoteResult, expected] of [
  ['status', 'running', 'completed', 'completed'],
  ['answer', 'running', 'completed', 'completed'],
  ['answer', 'running', 'unknown', 'unknown'],
  ['answer', 'unknown', 'running', 'unknown'],
  ['answer', 'completed', 'running', 'completed'],
] as const) {
  test(`${firstTool} keeps remote state ${expected} when status reports ${remoteStatus} and result reports ${remoteResult}`, async () => {
    const { ExternalAgent } = await import('@ovh/agents');
    const operations: string[] = [];
    const backend = new ExternalAgent({
      agentId,
      scheduler: scriptedAgent().timer.scheduler,
      operations: { submit: 'submit', status: 'status', result: 'result', steer: 'steer' },
      call: {
        invoke: (operation) => {
          operations.push(operation);
          switch (operation) {
            case 'submit':
              return Promise.resolve({ state: 'accepted', sessionId: 'external' });
            case 'status':
              return Promise.resolve({ state: remoteStatus });
            case 'result':
              return Promise.resolve({ state: remoteResult, output: 'Observed output' });
            default:
              return Promise.resolve({});
          }
        },
      },
    });
    const s = setup(backend, () => backend.attach(agentId, 'external'));
    try {
      const { taskId } = await running(s);
      expect(s.agents.result(taskId).state).toBe('running');
      const handlers = new Map<string, (input: JsonValue) => Promise<JsonValue>>();
      registerAgentTools({
        agents: s.agents,
        registry: { register: ({ name }, handler) => handlers.set(name, handler) },
        answer: (answer) => Promise.resolve(answer),
        prompt: taskText,
      });
      const status = () => handlers.get('status')!(statusArgs(taskId));
      if (firstTool === 'answer') {
        const outcome = await handlers.get('answer')!(
          answerArgs(taskId, { text: 'Only run the tests' }),
        ).catch((error: unknown) => error);
        expect(outcome).toBeInstanceOf(Error);
        expect(outcome).toMatchObject({
          message: expected === 'unknown' ? 'Task status is unknown' : 'Task is not running',
        });
      }
      expect(await status()).toMatchObject({ taskId, state: expected, canSteer: false });
      expect(operations.filter((operation) => operation === 'steer')).toEqual([]);
      expect(operations.filter((operation) => operation === 'submit')).toEqual(['submit']);
      expect(operations.slice(0, 3)).toEqual(['submit', 'status', 'result']);
    } finally {
      s.close();
    }
  });
}

for (const read of ['status', 'fetchResult'] as const) {
  test(`unknown external tasks retain ${read} reconciliation without resubmitting`, async () => {
    const { ExternalAgent } = await import('@ovh/agents');
    const methods: string[] = [];
    const backend = new ExternalAgent({
      agentId,
      scheduler: scriptedAgent().timer.scheduler,
      operations: { submit: 'submit', status: 'status', result: 'result' },
      call: {
        invoke: (method) => {
          methods.push(method);
          return Promise.resolve(
            method === 'submit'
              ? { state: 'accepted', sessionId: 'external' }
              : { state: 'completed', output: 'Reconciled remote result' },
          );
        },
      },
    });
    const s = setup(backend, () => backend.attach(agentId, 'external'));
    try {
      const accepted = s.agents.submit('worker', taskText('Remote task'), 'remote');
      for (let i = 0; i < 10; i++) await flush();
      const task = s.store.record(accepted.taskId)!;
      if (!('conversationId' in task)) throw new Error('Expected task record');
      s.store.putRecord({ ...task, state: 'unknown' });
      expect(await s.agents[read](accepted.taskId)).toMatchObject({
        state: 'completed',
        output: 'Reconciled remote result',
      });
      expect(methods.filter((method) => method === 'submit')).toHaveLength(1);
    } finally {
      s.close();
    }
  });
}

test('observed completion, failure, cancellation and connection loss revoke task permission grants', async () => {
  for (const ending of ['end_turn', 'refusal', 'cancelled', 'lost']) {
    const s = setup();
    const { taskId } = await running(s);
    const permission = (command: string, id: number) =>
      s.script.request(
        'session/request_permission',
        {
          toolCall: {
            toolCallId: String(id),
            title: 'Run tests',
            kind: 'execute',
            rawInput: { command },
          },
          options: [{ optionId: 'once', name: 'Once', kind: 'allow_once' }],
        },
        id,
      );
    permission('bun test a', 900);
    const first = s.inputs.list()[0]!;
    await s.inputs.answer({
      requestId: first.requestId,
      outcome: 'answered',
      optionId: 'once',
      scope: 'task',
    });
    permission('bun test b', 901);
    await flush();
    expect(s.inputs.list()).toEqual([]);
    expect(s.agents.result(taskId).state).toBe('running');
    if (ending === 'lost') {
      s.script.channels[0]!.events.lost();
      await flush();
    } else await s.script.finish(ending);
    expect(s.agents.result(taskId).state).toBe(
      ending === 'end_turn'
        ? 'completed'
        : ending === 'refusal'
          ? 'failed'
          : ending === 'lost'
            ? 'unknown'
            : 'cancelled',
    );
    // Probe the same permission key after the observed terminal event.
    const after = { ...first, requestId: parseId('req', s.ids.next('req')) };
    s.inputs.add(after, async () => {});
    expect(s.inputs.list()).toHaveLength(1);
    s.close();
  }
});

test('task list continuation reaches every older task in order', async () => {
  const s = setup();
  const ids = Array.from({ length: 23 }, (_, index) => {
    const id = parseId('task', s.ids.next('task'));
    s.store.putRecord({
      id,
      sessionId: s.session.id,
      conversationId: s.session.conversationId,
      state: 'completed',
      data: {
        agent: 'worker',
        title: `Task ${index}`,
        finishedAt: new Date(Date.UTC(2026, 11, 12, 0, index)).toISOString(),
      },
    });
    return id;
  });
  try {
    const first = await s.agents.tasks();
    const second = await s.agents.tasks(first.nextOffset!);
    const third = await s.agents.tasks(second.nextOffset!);
    expect([first.nextOffset, second.nextOffset, third.nextOffset]).toEqual([10, 20, null]);
    expect([first, second, third].map(({ total }) => total)).toEqual([23, 23, 23]);
    expect(
      [first, second, third].flatMap(({ tasks }) => tasks.map(({ taskId }) => taskId)),
    ).toEqual(ids.reverse());
  } finally {
    s.close();
  }
});
