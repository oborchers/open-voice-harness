import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startTestRuntime as start } from '../fixtures/runtime';
import { modelPeer } from './model-peer';
import { waitAgentTask } from './agent-wait';
import { taskText } from '@ovh/core';
import { readUsage } from '@ovh/server';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentChannelEvents,
  JsonValue,
  LiveSocketEvents,
  ExternalInput,
  TaskId,
} from '@ovh/core/contracts';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function usageWindow() {
  const now = Date.now();
  return {
    from: new Date(now - 60_000).toISOString(),
    until: new Date(now + 60_000).toISOString(),
    offset: 0,
  };
}
function config(modelUrl?: string, stream = false, credentialed = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-agent-dispatch-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    'config_version=1\n[profile]\nprompt="Test profile"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "test-live"\nvoice = "nuri"\nresponsesModel = "gpt-5.4"\ntransport = "websocket"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test-backend"\napi_key = "env:OPENAI_API_KEY"\n[profile.agents.worker]\nbackend="acp"\nharness="codex"\nharness_model="gpt-5.4"\ncommand="scripted-acp"\n',
  );
  if (modelUrl) {
    appendFileSync(
      join(home, 'config.toml'),
      `
[profile.agents.direct]
backend="builtin"
[profile.agents.direct.model]
adapter="openai-compatible"
model="gpt-5.4"
base_url=${JSON.stringify(modelUrl)}
stream=${stream}
${credentialed ? 'api_key="env:OPENAI_API_KEY"' : ''}
input_cost_per_token=0.01
output_cost_per_token=0.02
`,
    );
  }
  return { cwd, home, port: 0 };
}
test('one Live dispatcher exposes agent tools, forwards exact permission choice and leaves accepted work alive after detach', async () => {
  const peer = modelPeer('openai-compatible', 'stop');
  const options = config(peer.url, false, true);
  let provider!: LiveSocketEvents,
    agent!: AgentChannelEvents,
    promptId: JsonValue = 0;
  const started = deferred<void>(),
    prompted = deferred<void>(),
    requested = deferred<void>(),
    completed = deferred<void>();
  const outputs = new Map<string, ReturnType<typeof deferred<ExternalInput>>>();
  let startup:
    { session: { delegation: { responses: { tools: { name?: string }[] } } } } | undefined;
  let permission: JsonValue = null;
  const prompts: Array<string | undefined> = [];
  let liveConnections = 0;
  let lateProviderFrames = 0;
  let detached = false;
  const runtime = start(options, {
    liveSockets: {
      open: (events) => {
        liveConnections++;
        provider = events;
        queueMicrotask(() => events.open());
        return {
          close: () => {},
          send: (line) => {
            if (detached) lateProviderFrames++;
            const value = JSON.parse(line) as {
              type: string;
              item: { call_id: string; output: string };
            };
            if (value.type === 'session.start') {
              startup = JSON.parse(line) as typeof startup;
              queueMicrotask(() =>
                events.message(JSON.stringify({ type: 'session.started', session: {} })),
              );
            }
            if (value.type === 'response.item.create')
              outputs
                .get(value.item.call_id)
                ?.resolve((JSON.parse(value.item.output) as { external: ExternalInput }).external);
            return true;
          },
        };
      },
    },
    agents: {
      processes: {
        open: (launch, events) => {
          agent = events;
          return Promise.resolve({
            close: () => {},
            send: (line) => {
              const value = JSON.parse(line) as {
                id: JsonValue;
                method?: string;
                result?: JsonValue;
              };
              if (value.method === 'initialize')
                queueMicrotask(() =>
                  events.line(
                    JSON.stringify({
                      id: value.id,
                      result: { protocolVersion: 1, agentInfo: { version: '2.13.0' } },
                    }),
                  ),
                );
              if (value.method === 'session/new')
                queueMicrotask(() =>
                  events.line(
                    JSON.stringify({ id: value.id, result: { sessionId: 'live-agent' } }),
                  ),
                );
              if (value.method === 'session/prompt') {
                prompts.push(launch.harness_model);
                promptId = value.id;
                prompted.resolve();
              }
              if (value.id === 900) permission = value.result ?? null;
            },
          });
        },
      },
    },
  });
  runtime.live.subscribe((event) => {
    if (event.type === 'ready') started.resolve();
  });
  runtime.attention.subscribe(() => {
    if (runtime.inputs.list().length) requested.resolve();
    else if (runtime.attention.snapshot().summary.includes('Task finished after rejection'))
      completed.resolve();
  });
  const client = new WebSocket(runtime.url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
  const closed = deferred<void>();
  client.onclose = () => closed.resolve();
  client.onopen = () => client.send(JSON.stringify({ type: 'hello', version: 1 }));
  const call = (name: string, args: JsonValue, id: string) => {
    const result = deferred<ExternalInput>();
    outputs.set(id, result);
    const event = (value: object) =>
      provider.message(JSON.stringify({ type: 'response.event', delegation_id: id, event: value }));
    event({ type: 'response.created', response: { id } });
    event({
      type: 'response.output_item.done',
      response_id: id,
      item: { type: 'function_call', name, call_id: id, arguments: JSON.stringify(args) },
    });
    event({ type: 'response.completed', response: { id } });
    return result.promise;
  };
  try {
    await started.promise;
    expect(
      startup?.session.delegation.responses.tools.some((tool) => tool.name === 'agent_submit'),
    ).toBe(true);
    expect(
      startup?.session.delegation.responses.tools.some((tool) => tool.name === 'request_answer'),
    ).toBe(true);
    expect(runtime.tools.unavailable).toEqual([]);
    const listed = await call('agent_list', {}, 'list');
    expect(JSON.parse(listed.text)).toMatchObject({
      result: [
        { name: 'worker', executionRoute: 'agent_managed' },
        { name: 'direct', executionRoute: 'direct_model_api' },
      ],
    });
    const settings = await fetch(new URL('/v1/settings/live?catalog=false', runtime.url));
    expect(await settings.json()).toMatchObject({
      callReasoning: { model: 'gpt-5.4' },
      agents: [
        { name: 'worker', executionRoute: 'agent_managed' },
        { name: 'direct', executionRoute: 'direct_model_api' },
      ],
    });
    const direct = await call(
      'agent_submit',
      { agent: 'direct', prompt: 'Check the direct path', idempotency_key: 'direct' },
      'submit-direct',
    );
    const directTask = parseId(
      'task',
      (JSON.parse(direct.text) as { result: { taskId: string } }).result.taskId,
    );
    expect(JSON.parse(direct.text)).toMatchObject({
      result: { executionRoute: 'direct_model_api' },
    });
    await waitAgentTask(runtime.store, directTask, 'completed');
    expect(peer.requests.map(({ body }) => body['model'])).toEqual(['gpt-5.4']);
    expect(prompts).toEqual([]);
    const accepted = await call(
      'agent_submit',
      { agent: 'worker', prompt: 'Run tests', idempotency_key: 'one' },
      'submit',
    );
    expect(accepted.source).toBe('tool:agent_submit');
    expect(JSON.parse(accepted.text)).toMatchObject({
      status: 'succeeded',
      result: { state: 'accepted', executionRoute: 'agent_managed' },
    });
    await prompted.promise;
    agent.line(
      JSON.stringify({
        id: 900,
        method: 'session/request_permission',
        params: {
          sessionId: 'live-agent',
          toolCall: { toolCallId: 'test', title: 'Run tests', rawInput: { command: 'bun test' } },
          options: [
            { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject', name: 'Reject once', kind: 'reject_once' },
          ],
        },
      }),
    );
    await requested.promise;
    const input = runtime.inputs.list()[0]!;
    const replay = await call(
      'agent_submit',
      { agent: 'worker', prompt: 'Run tests', idempotency_key: 'one' },
      'submit-replay',
    );
    expect(JSON.parse(replay.text)).toMatchObject({
      result: { taskId: input.taskId, executionRoute: 'agent_managed' },
    });
    const answered = await call(
      'request_answer',
      {
        request_id: input.requestId,
        outcome: 'declined',
        option_id: null,
        text: null,
        content_json: null,
        scope: null,
      },
      'answer',
    );
    expect(JSON.parse(answered.text)).toMatchObject({
      status: 'succeeded',
      result: { optionId: 'reject' },
    });
    const readPermission = (): JsonValue => permission;
    expect(readPermission()).toEqual({ outcome: { outcome: 'selected', optionId: 'reject' } });
    client.send(JSON.stringify({ type: 'finish' }));
    await closed.promise;
    detached = true;
    expect(runtime.agents.result(input.taskId!).state).toBe('running');
    agent.line(
      JSON.stringify({
        method: 'session/update',
        params: {
          sessionId: 'live-agent',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Task finished after rejection' },
          },
        },
      }),
    );
    agent.line(JSON.stringify({ id: promptId, result: { stopReason: 'end_turn' } }));
    await completed.promise;
    expect(runtime.agents.result(input.taskId!)).toMatchObject({
      state: 'completed',
      output: 'Task finished after rejection',
      executionRoute: 'agent_managed',
    });
    const stored = runtime.store.record(input.taskId!);
    if (!stored) throw new Error('Missing completed task');
    const history = runtime.store.conversations.history(stored.sessionId);
    expect(
      history.find(
        ({ taskId, toolEvent }) => taskId === input.taskId && toolEvent?.kind === 'agent_result',
      ),
    ).toMatchObject({
      text: 'Task finished after rejection',
      toolEvent: { executionRoute: 'agent_managed' },
    });
    expect(prompts).toEqual(['gpt-5.4']);
    expect(peer.requests).toHaveLength(1);
    expect(liveConnections).toBe(1);
    expect(lateProviderFrames).toBe(0);
    const usage = readUsage(options, usageWindow());
    expect(
      usage.evidence.find(({ source, taskId }) => source === 'agent' && taskId === input.taskId),
    ).toMatchObject({ payer: 'external', model: 'gpt-5.4' });
    expect(
      usage.evidence.find(({ source, taskId }) => source === 'agent' && taskId === directTask),
    ).toMatchObject({ payer: 'operator', model: 'gpt-5.4' });
    expect(
      usage.evidence.find(({ source, taskId }) => source === 'builtin' && taskId === directTask),
    ).toMatchObject({ payer: 'operator', model: 'gpt-5.4', estimated: true });
    expect(usage.evidence.filter(({ taskId }) => taskId === input.taskId)).toHaveLength(1);
    expect(usage.knownUsd).toBe(
      usage.evidence.find(({ source }) => source === 'builtin')?.usd ?? -1,
    );
    expect(usage.totals.find(({ source }) => source === 'reasoning')?.missing).toHaveProperty(
      'model_usage_unconfirmed',
    );
  } finally {
    client.close();
    runtime.close();
    peer.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});

test('agent dispatch uses the same pre_tool interception before starting any backend', async () => {
  const options = config();
  writeFileSync(
    join(options.home, 'hooks.toml'),
    `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=["-e","process.exit(1)"]\n`,
  );
  let starts = 0;
  const runtime = start(options, {
    agents: {
      processes: {
        open: () => {
          starts++;
          return Promise.reject(new Error('Unexpected process start'));
        },
      },
    },
  });
  try {
    const result = await runtime.tools.invoke('agent_submit', {
      agent: 'worker',
      prompt: 'Run tests',
      idempotency_key: 'one',
    });
    expect(JSON.parse(result.text)).toMatchObject({ status: 'denied' });
    expect(starts).toBe(0);
    expect(
      runtime.store
        .records(runtime.store.resume(options.cwd).id)
        .filter((record) => record.id.startsWith('task_')),
    ).toEqual([]);
  } finally {
    runtime.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});

for (const stream of [false, true]) {
  test(`a lost direct model response makes one request with stream=${stream}`, async () => {
    const peer = modelPeer('openai-compatible', 'unavailable');
    const options = config(peer.url, stream, true);
    let agentStarts = 0;
    const runtime = start(options, {
      secrets: {
        registry: new Map([
          [
            'env',
            {
              get: () => Promise.resolve('fixture-model-key'),
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
      agents: {
        processes: {
          open: () => {
            agentStarts++;
            return Promise.reject(new Error('Unexpected fallback'));
          },
        },
      },
    });
    try {
      const input = { agent: 'direct', prompt: 'Run tests', idempotency_key: 'no-retry' };
      const submit = async () => {
        const response = await runtime.tools.invoke('agent_submit', input);
        return (JSON.parse(response.text) as { result: { taskId: string } }).result.taskId;
      };
      const id = parseId('task', await submit());
      await waitAgentTask(runtime.store, id, 'failed');
      expect(await submit()).toBe(id);
      expect(peer.requests.map(({ body }) => body['model'])).toEqual(['gpt-5.4']);
      expect(agentStarts).toBe(0);
      expect(
        readUsage(options, usageWindow()).evidence.filter(({ source }) => source === 'builtin'),
      ).toMatchObject([
        { taskId: id, payer: 'operator', requests: 1, gap: 'model_usage_unconfirmed' },
      ]);
    } finally {
      runtime.close();
      peer.close();
      rmSync(options.cwd, { recursive: true, force: true });
    }
  });
}

test('reopening a conversation keeps the original route across reconfiguration and preserves unknown outcomes', async () => {
  const peer = modelPeer('openai-compatible', 'stop');
  const options = config(peer.url);
  const prompt = taskText('Check the route');
  const legacyId = parseId('task', 'task_' + '0'.repeat(26));
  const acceptDirect = async () => {
    const runtime = start(options);
    try {
      const accepted = runtime.agents.submit('direct', prompt, 'durable-route');
      await waitAgentTask(runtime.store, accepted.taskId, 'completed');
      const stored = runtime.store.record(accepted.taskId);
      if (!stored || !('conversationId' in stored)) throw new Error('Missing task');
      const { executionRoute, ...legacyData } = stored.data;
      expect(executionRoute).toBe('direct_model_api');
      runtime.store.putRecord({ ...stored, id: legacyId, data: legacyData });
      return accepted;
    } finally {
      runtime.close();
    }
  };

  try {
    const accepted = await acceptDirect();
    writeFileSync(
      join(options.home, 'config.toml'),
      `config_version=1
[profile.agents.direct]
backend="external-mcp"
sessionRef="fixture-agent"
[profile.agents.direct.operations]
submit="sessions__submit"
[profile.agents.fallback]
backend="builtin"
[profile.agents.fallback.model]
adapter="openai-compatible"
model="gpt-5.4"
base_url=${JSON.stringify(peer.url)}
`,
    );
    const operations: string[] = [];
    const runtime = start(options, {
      agents: {
        mcp: {
          discover: () => Promise.resolve(),
          invoke: (name) => {
            operations.push(name);
            return Promise.reject(new Error('Lost after external agent accepted the task'));
          },
        },
      },
    });
    try {
      expect(runtime.agents.list()).toMatchObject([
        { name: 'direct', executionRoute: 'agent_managed' },
        { name: 'fallback', executionRoute: 'direct_model_api' },
      ]);
      expect(runtime.agents.submit('direct', prompt, 'durable-route')).toEqual(accepted);
      const { tasks } = await runtime.agents.tasks();
      expect(tasks.find(({ taskId }) => taskId === accepted.taskId)?.executionRoute).toBe(
        'direct_model_api',
      );
      expect(tasks.find(({ taskId }) => taskId === legacyId)?.executionRoute).toBe('unknown');
      const lost = runtime.agents.submit('direct', prompt, 'managed-loss');
      await waitAgentTask(runtime.store, lost.taskId, 'unknown');
      expect(runtime.agents.submit('direct', prompt, 'managed-loss')).toEqual(lost);
      expect(runtime.agents.result(lost.taskId)).toMatchObject({
        state: 'unknown',
        executionRoute: 'agent_managed',
      });
      expect(operations).toEqual(['sessions__submit']);
      expect(peer.requests).toHaveLength(1);
    } finally {
      runtime.close();
    }
    await verifyRemovedAgent(options, accepted.taskId);
    expect(peer.requests).toHaveLength(1);
  } finally {
    peer.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});

async function verifyRemovedAgent(options: ReturnType<typeof config>, id: TaskId) {
  writeFileSync(join(options.home, 'config.toml'), 'config_version=1');
  const runtime = start(options);
  const select = (path: string) =>
    fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: { 'Idempotency-Key': 'select-history' },
    });
  try {
    const task = runtime.store.record(id);
    if (!task || !('conversationId' in task)) throw new Error('Missing historical task');
    expect(runtime.agents.list()).toEqual([]);
    expect((await select('/v1/conversations')).status).toBe(200);
    expect(
      await Promise.allSettled([runtime.agents.status(id), runtime.agents.fetchResult(id)]),
    ).toMatchObject([
      { status: 'rejected', reason: { message: 'Unknown task' } },
      { status: 'rejected', reason: { message: 'Unknown task' } },
    ]);
    expect((await select(`/v1/conversations/${task.conversationId}/resume`)).status).toBe(200);
    for (const operation of ['agent_status', 'agent_result']) {
      const response = await runtime.tools.invoke(
        operation,
        operation === 'agent_status'
          ? { task_id: id }
          : { task_id: id, offset: null, length: null, view: null },
      );
      expect(JSON.parse(response.text)).toMatchObject({
        status: 'succeeded',
        result: {
          taskId: id,
          state: 'completed',
          executionRoute: 'direct_model_api',
          ...(operation === 'agent_status' ? { canSteer: false } : {}),
          output: 'Done',
        },
      });
    }
    const tasks = await runtime.tools.invoke('agent_tasks', { offset: null });
    const { result } = JSON.parse(tasks.text) as {
      result: { tasks: { taskId: string; executionRoute: string; canSteer: boolean }[] };
    };
    expect(result.tasks.find(({ taskId }) => taskId === id)).toMatchObject({
      executionRoute: 'direct_model_api',
      canSteer: false,
    });
    const steer = await runtime.tools.invoke('agent_steer', { task_id: id, prompt: 'More work' });
    expect(JSON.parse(steer.text)).toMatchObject({
      status: 'failed',
      result: { error: 'Task is not running' },
    });
  } finally {
    runtime.close();
  }
}
