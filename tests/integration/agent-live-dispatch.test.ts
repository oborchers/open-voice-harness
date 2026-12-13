import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startTestRuntime as start } from '../fixtures/runtime';
import type {
  AgentChannelEvents,
  JsonValue,
  LiveSocketEvents,
  ExternalInput,
} from '@ovh/core/contracts';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function config() {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-agent-dispatch-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    'config_version=1\n[profile]\nprompt="Test profile"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "test-live"\nvoice = "nuri"\nresponsesModel = "test-backend"\ntransport = "websocket"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test-backend"\napi_key = "env:OPENAI_API_KEY"\n[profile.agents.worker]\nbackend="acp"\nharness="codex"\ncommand="scripted-acp"\n',
  );
  return { cwd, home, port: 0 };
}
test('one Live dispatcher exposes agent tools, forwards exact permission choice and leaves accepted work alive after detach', async () => {
  const options = config();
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
  const runtime = start(options, {
    liveSockets: {
      open: (events) => {
        provider = events;
        queueMicrotask(() => events.open());
        return {
          close: () => {},
          send: (line) => {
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
        open: (_launch, events) => {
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
    else if (runtime.attention.snapshot().summary.includes('completed')) completed.resolve();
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
    const accepted = await call(
      'agent_submit',
      { agent: 'worker', prompt: 'Run tests', idempotency_key: 'one' },
      'submit',
    );
    expect(accepted.source).toBe('tool:agent_submit');
    expect(JSON.parse(accepted.text)).toMatchObject({
      status: 'succeeded',
      result: { state: 'accepted' },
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
    client.close();
    await closed.promise;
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
    });
    expect(runtime.attention.snapshot().count).toBe(1);
    expect(runtime.store.events(0).filter((event) => event.type === 'tool.succeeded')).toHaveLength(
      2,
    );
  } finally {
    client.close();
    runtime.close();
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
