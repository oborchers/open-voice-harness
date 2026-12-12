import { waitAgentTask } from './agent-wait';
import { rpc } from './mcp-helper';
import { FakeAgent } from '@ovh/agents';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start, createToken } from '@ovh/server';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, LiveTool, PendingInput } from '@ovh/core/contracts';
import { taskText } from '@ovh/core';
import { agentRuntime } from '../../packages/server/src/bootstrap/agents';
import { api } from '../../packages/server/src/ingress/api';
import { harness } from '../unit/helpers';
import { effectiveConfig, Tokens } from '@ovh/core';
import { digest } from '../../packages/server/src/platform/runtime';
function folder(config: string) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-agents-'));
  const home = join(root, 'global');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), 'config_version=1\n' + config);
  return { cwd: root, home, port: 0 };
}
function registry() {
  const definitions: LiveTool[] = [];
  const handlers = new Map<string, (input: JsonValue) => Promise<JsonValue>>();
  return {
    register: (definition: LiveTool, handler: (input: JsonValue) => Promise<JsonValue>) => {
      definitions.push(definition);
      handlers.set(definition.name, handler);
    },
    definitions,
    handlers,
  };
}
function config(mode: string) {
  return `[profile.agents.worker]\nbackend="acp"\nharness="codex"\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(resolve('tests/fixtures/acp-peer.ts'))},"${mode}"]\n`;
}
test('bootstrap config connects registered agent tools to durable state and REST answers', async () => {
  const options = folder(config('permission'));
  const tools = registry();
  const runtime = start(options, { agents: { registry: tools } });
  try {
    expect(tools.definitions.some((tool) => tool.name === 'agent_submit')).toBe(true);
    let notice: () => void = () => {};
    const announced = new Promise<void>((resolve) => {
      notice = resolve;
    });
    runtime.attention.subscribe(() => notice());
    const result = (await tools.handlers.get('agent_submit')!({
      agent: 'worker',
      prompt: 'Run tests',
      idempotency_key: 'one',
    })) as { taskId: string };
    await announced;
    expect(runtime.attention.snapshot().count).toBeGreaterThan(0);
    const request = runtime.inputs.list()[0]!;
    const invalid = await fetch(runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: request.requestId, outcome: 'timeout' }),
    });
    expect(invalid.status).toBe(400);
    const response = await fetch(runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: request.requestId, outcome: 'declined' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: 'answered', optionId: 'reject' });
    expect(runtime.agents.result(parseId('task', result.taskId)).state).toBe('running');
    runtime.close();
  } finally {
    runtime.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});
test('external session events require matching authenticated sender and deduplicate callbacks', async () => {
  const options = folder(
    '[auth]\nmode="token"\n[profile.agents.worker]\nbackend="external-mcp"\nsessionRef="external"\nsender="session-sender"\n[profile.agents.worker.operations]\nsubmit="test__send"\nstatus="test__status"\nresult="test__result"\nanswer="test__answer"\n',
  );
  const token = createToken(options, 'session-sender');
  const wrong = createToken(options, 'other');
  const calls: string[] = [];
  const runtime = start(options, {
    agents: {
      mcp: {
        invoke: (name) => {
          calls.push(name);
          return Promise.resolve({ state: 'accepted', output: 'done' });
        },
      },
    },
  });
  try {
    await runtime.agents.start('worker');
    const accepted = runtime.agents.submit('worker', taskText('Run tests'), 'one');
    await Promise.resolve();
    await Promise.resolve();
    const agents = runtime.agents.list() as { agentId: string }[];
    const agentId = parseId('agt', agents[0]!.agentId);
    const input: PendingInput = {
      requestId: parseId('req', 'req_' + '7'.repeat(26)),
      source: 'external',
      correlationId: 'tool-question',
      kind: 'input',
      question: 'Which tests?',
      options: [],
      details: {},
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      taskId: accepted.taskId,
      backendGen: 1,
    };
    const event = {
      type: 'request',
      agentId,
      taskId: accepted.taskId,
      backendGen: 1,
      request: input,
    };
    const send = (bearer: string, key = 'event') =>
      fetch(runtime.url + 'v1/agents/events', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
          'idempotency-key': key,
        },
        body: JSON.stringify(event),
      });
    expect((await send('invalid')).status).toBe(401);
    expect((await send(wrong)).status).toBe(400);
    expect((await send(token)).status).toBe(200);
    expect((await send(token)).status).toBe(200);
    expect(runtime.inputs.list()).toHaveLength(1);
    await runtime.inputs.answer({ requestId: input.requestId, outcome: 'answered', text: 'unit' });
    expect(calls).toContain('test__answer');
    const completed = { ...event, type: 'completed', output: 'Tests passed' };
    const response = await fetch(runtime.url + 'v1/agents/events', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': 'completed',
      },
      body: JSON.stringify(completed),
    });
    expect(response.status).toBe(200);
    const query = { name: 'agent_status', arguments: { task_id: accepted.taskId } };
    const status = await rpc(runtime.url, 'tools/call', query, false, {
      authorization: `Bearer ${token}`,
    });
    expect(status.result).toMatchObject({
      structuredContent: { taskId: accepted.taskId, output: 'Tests passed' },
    });
    const denied = await rpc(runtime.url, 'tools/call', query, false, {
      authorization: `Bearer ${wrong}`,
    });
    expect(denied.error).toMatchObject({ code: -32004, message: 'Task not found' });
    const unknown = await rpc(
      runtime.url,
      'tools/call',
      { ...query, arguments: { task_id: 'task_' + '9'.repeat(26) } },
      false,
      { authorization: `Bearer ${token}` },
    );
    expect(unknown.error).toEqual(denied.error);
    expect(runtime.agents.result(accepted.taskId)).toMatchObject({
      state: 'completed',
      output: 'Tests passed',
    });
  } finally {
    runtime.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});
test('unknown backends and incomplete configured agents fail before any process starts', () => {
  for (const text of [
    '[profile.agents.worker]\nbackend="missing"',
    '[profile.agents.worker]\nbackend="codex-acp"',
    '[profile.agents.worker]\nbackend="acp"\nharness="codex"',
    '[profile.agents.worker]\nbackend="external-mcp"',
  ]) {
    const options = folder(text);
    try {
      expect(() => start(options)).toThrow();
    } finally {
      rmSync(options.cwd, { recursive: true, force: true });
    }
  }
});
test('unconfigured ingress returns 503 and malformed wire payloads never enter state', async () => {
  const h = harness();
  const session = h.store.resume('/test');
  const handler = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store: h.store,
    tokens: new Tokens(h.db, digest),
    config: effectiveConfig([], false),
    sessionId: session.id,
    origins: new Set(['http://localhost']),
    openapi: {},
  });
  for (const path of ['agents/events', 'requests/answer']) {
    const response = await handler(
      new Request('http://localhost/v1/' + path, {
        method: 'POST',
        body: '{}',
        headers: { host: 'localhost' },
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: path === 'agents/events' ? 'Agent ingress unavailable' : 'Request answers unavailable',
    });
  }
  const runtime = agentRuntime({
    store: h.store,
    sessionId: session.id,
    cwd: '/test',
    config: effectiveConfig([], false).values,
    adapters: { processes: { open: () => Promise.reject(new Error('unused')) } },
  });
  expect(() =>
    runtime.event(
      {
        type: 'lost',
        taskId: parseId('task', 'task_' + '1'.repeat(26)),
        agentId: parseId('agt', 'agt_' + '1'.repeat(26)),
        backendGen: 1,
      },
      'bad',
    ),
  ).toThrow();
  expect(runtime.attention.snapshot().count).toBe(0);
  expect(JSON.parse(runtime.attention.snapshot().summary)).toMatchObject({
    totals: { records: 0 },
  });
  runtime.close();
  h.store.close();
});

test('agent registry accepts a new backend string and consumes selected sources without discovering files', async () => {
  const options = folder(config('end'));
  const launches: import('@ovh/core/contracts').AgentLaunch[] = [];
  const h = harness();
  const session = h.store.resume('/test');
  const sources = {
    instructions: [{ path: '/virtual/rule', text: 'resolved rule' }],
    skills: [{ path: '/virtual/skill/SKILL.md' }],
    mcpServers: [],
  };
  const configured = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          profile: { agents: { worker: { backend: 'acp', harness: 'codex', command: 'fake' } } },
        },
      },
    ],
    false,
  ).values;
  const process = {
    open: (
      launch: import('@ovh/core/contracts').AgentLaunch,
      events: import('@ovh/core/contracts').AgentChannelEvents,
    ) => {
      launches.push(launch);
      return Promise.resolve({
        close: () => {},
        send: (line: string) => {
          const value = JSON.parse(line) as { id: number; method: string };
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
              events.line(JSON.stringify({ id: value.id, result: { sessionId: 'resolved' } })),
            );
        },
      });
    },
  };
  const runtime = agentRuntime({
    store: h.store,
    sessionId: session.id,
    cwd: options.cwd,
    config: configured,
    adapters: { sources, processes: process },
  });
  await runtime.agents.start('worker');
  expect(launches).toHaveLength(0);
  const task = runtime.agents.submit('worker', taskText('Check sources'), 'source-check');
  await waitAgentTask(h.store, task.taskId, 'running');
  expect(launches[0]).toMatchObject({
    rules: [],
    skills: [],
    mcpServers: [],
  });
  expect(launches[0]?.ruleText).toBeUndefined();
  runtime.close();
  const { FakeAgent } = await import('@ovh/agents');
  const custom = agentRuntime({
    store: h.store,
    sessionId: session.id,
    cwd: options.cwd,
    config: effectiveConfig(
      [
        {
          name: 'test',
          value: {
            config_version: 1,
            profile: { agents: { custom: { backend: 'another-backend' } } },
          },
        },
      ],
      false,
    ).values,
    adapters: {
      backends: new Map([
        [
          'another-backend',
          ({ id }) => ({ backend: new FakeAgent(id), connect: () => Promise.resolve() }),
        ],
      ]),
    },
  });
  expect(await custom.agents.start('custom')).toHaveProperty('agentId');
  custom.close();
  h.store.close();
  rmSync(options.cwd, { recursive: true, force: true });
});

test('attention summaries are bounded while full pending requests remain available', () => {
  const options = folder(
    '[profile.agent_presentation]\nmax_chars=128\n[profile.strings]\nagent_truncated="gekürzt, {remaining} weitere Zeichen"\n',
  );
  const runtime = start(options);
  try {
    const input: PendingInput = {
      requestId: parseId('req', 'req_' + '8'.repeat(26)),
      source: 'worker',
      correlationId: 'one',
      kind: 'input',
      question: 'long question '.repeat(1000),
      options: [],
      details: { text: 'long details '.repeat(1000) },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    runtime.inputs.add(input, () => Promise.resolve());
    expect(runtime.attention.snapshot().summary.length).toBeLessThanOrEqual(128);
    expect(JSON.parse(runtime.attention.snapshot().summary)).toMatchObject({
      omitted: { records: 1 },
    });
    expect(runtime.inputs.list()[0]?.question).toBe(input.question);
    expect(runtime.inputs.list()[0]?.presentation?.question).toContain('gekürzt');
  } finally {
    runtime.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});

test('the optional MCP client port discovers a configured server before its first agent operation', async () => {
  const options = folder(
    '[profile.agents.worker]\nbackend="external-mcp"\nsessionRef="example"\n[profile.agents.worker.operations]\nsubmit="sessions__submit"\n',
  );
  const order: string[] = [];
  let invoked: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    invoked = resolve;
  });
  const runtime = start(options, {
    agents: {
      mcp: {
        discover: (server) => {
          order.push('discover:' + server);
          return Promise.resolve();
        },
        invoke: (name) => {
          order.push(name);
          return Promise.resolve({ state: 'accepted' });
        },
      },
    },
  });
  runtime.store.subscribe((event) => {
    if (
      event.type === 'record.changed' &&
      (event.data as { id?: string; state?: string }).id?.startsWith('task_') &&
      (event.data as { state?: string }).state === 'accepted'
    )
      invoked();
  });
  try {
    const task = runtime.agents.submit('worker', taskText('Run tests'), 'one');
    await ready;
    expect(order).toEqual(['discover:sessions', 'sessions__submit']);
    expect(runtime.agents.result(task.taskId).state).toBe('accepted');
  } finally {
    runtime.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});

test('the merged source loader hands selected rule text and skill files to the existing agent factory', async () => {
  const options = folder(
    '[profile.agents.worker]\nbackend="acp"\nharness="codex"\ntranslate_sources=true\ncommand="scripted-acp"\n[profile.sources]\nskill_paths=["skills"]\n',
  );
  writeFileSync(join(options.home, 'AGENTS.md'), 'LOADED_RULE_FOR_AGENT');
  const skill = join(options.home, 'skills', 'handoff');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    '---\nname: handoff\ndescription: Check source handoff.\n---\nSelected skill body.\n',
  );
  const launches: import('@ovh/core/contracts').AgentLaunch[] = [];
  const runtime = start(options, {
    agents: {
      processes: {
        open: (launch, events) => {
          launches.push(launch);
          return Promise.resolve({
            close: () => {},
            send: (line) => {
              const value = JSON.parse(line) as { id: number; method: string };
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
                    JSON.stringify({ id: value.id, result: { sessionId: 'loaded-sources' } }),
                  ),
                );
            },
          });
        },
      },
    },
  });
  try {
    await runtime.agents.start('worker');
    expect(launches).toHaveLength(0);
    const task = runtime.agents.submit('worker', taskText('Check sources'), 'source-check');
    await waitAgentTask(runtime.store, task.taskId, 'running');
    expect(runtime.sources.instructions).toHaveLength(1);
    expect(launches[0]?.ruleText).toBe('LOADED_RULE_FOR_AGENT');
    expect(launches[0]?.skills).toEqual([realpathSync(join(skill, 'SKILL.md'))]);
  } finally {
    runtime.close();
    rmSync(options.cwd, { recursive: true, force: true });
  }
});

test('backend minimum guarantee fails before connect and agent override retains legacy behavior', () => {
  const h = harness();
  const sessionId = h.store.resume('/guarantee').id;
  let connections = 0;
  const backend = new FakeAgent(parseId('agt', 'agt_' + '1'.repeat(26)));
  const adapters = {
    backends: new Map([
      [
        'test',
        () => ({
          backend,
          connect: () => {
            connections++;
            return Promise.resolve();
          },
        }),
      ],
    ]),
  };
  const make = (minimum: string, override?: string) =>
    agentRuntime({
      store: h.store,
      sessionId,
      cwd: '/guarantee',
      adapters,
      config: effectiveConfig(
        [
          {
            name: 'profile',
            value: {
              config_version: 1,
              profile: {
                minimum_effect_guarantee: minimum,
                agents: {
                  worker: {
                    backend: 'test',
                    ...(override ? { minimum_effect_guarantee: override } : {}),
                  },
                },
              },
            },
          },
        ],
        false,
      ).values,
    });
  try {
    expect(() => make('gated')).toThrow('below profile minimum');
    expect(connections).toBe(0);
    make('gated', 'opaque').close();
    make('opaque').close();
    expect(connections).toBe(0);
  } finally {
    h.store.close();
  }
});
