import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import type { ExternalInput, JsonValue, ModelStep } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider as gptPeer } from './live-tool-helper';
import { classicDiscovery } from './mcp-helpers';

type Adapter = 'gpt-live' | 'gemini-live';
type Outcome = { status: string; result: JsonValue };
type Declared = { name: string; description: string } & Record<string, unknown>;
type Request = { id?: number; method: string; params: Record<string, JsonValue> };

function sessionServer() {
  const calls: JsonValue[] = [];
  const tool = {
    name: 'ask_session',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { session: { type: 'string' } },
      required: ['session'],
    },
  };
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(input) {
      if (input.method !== 'POST') return new Response(null, { status: 405 });
      const call = (await input.json()) as Request;
      if (call.id === undefined) return new Response(null, { status: 202 });
      const respond = (result: unknown) => Response.json({ jsonrpc: '2.0', id: call.id, result });
      if (call.method === 'server/discover') return classicDiscovery(call.id);
      if (call.method === 'initialize')
        return respond({
          protocolVersion: call.params['protocolVersion'],
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture', version: '1' },
        });
      if (call.method === 'tools/list') return respond({ tools: [tool] });
      calls.push(call.params['arguments']!);
      return respond({ content: [{ type: 'text', text: 'Version 2 is running.' }] });
    },
  });
  return { url: app.url, calls, stop: () => void app.stop(true) };
}

function voice(adapter: Adapter, mcpUrl?: URL, extra = '') {
  const root = mkdtempSync(join(tmpdir(), 'ovh-agent-names-'));
  const gemini = adapter === 'gemini-live' ? geminiPeer() : undefined;
  const gpt = gemini ? undefined : gptPeer();
  const example = gemini ? 'gemini-live' : 'german';
  writeFileSync(
    join(root, 'config.toml'),
    readFileSync(`examples/${example}/profile.toml`, 'utf8') +
      '\n[profile.approvals]\nmode="auto"\n[profile.agents.worker]\nbackend="scripted"\n' +
      extra,
  );
  if (mcpUrl)
    writeFileSync(
      join(root, 'mcp.toml'),
      `config_version=1\n[servers.desk]\ntransport="http"\nurl="${mcpUrl}"\n`,
    );
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    {
      liveSockets: gemini?.factory ?? gpt!.factory,
      agents: {
        backends: new Map([
          [
            'scripted',
            ({ id }) => ({ backend: new FakeAgent(id), connect: () => Promise.resolve() }),
          ],
        ]),
      },
    },
  );
  const cleanup: (() => void)[] = [];
  let calls = 0;
  async function call(name: string, args: JsonValue): Promise<Outcome> {
    const id = `call_${++calls}`;
    if (gemini) {
      const result = gemini.result(id);
      gemini.call({ id, name, args });
      return (await result).response.output;
    }
    const result = gpt!.result(id);
    gpt!.call(id, name, args);
    const { external } = JSON.parse((await result).item.output) as { external: ExternalInput };
    return JSON.parse(external.text) as Outcome;
  }
  /** The declaration of a tool as the provider received it. */
  function declared(name: string): Declared {
    const frames = (gemini?.frames ?? gpt!.requests) as unknown[];
    const find = (value: unknown): Declared | undefined => {
      if (!value || typeof value !== 'object') return;
      if ((value as Declared).name === name && 'description' in value) return value as Declared;
      for (const child of Object.values(value)) {
        const found = find(child);
        if (found) return found;
      }
    };
    return find(frames)!;
  }
  async function settings(route: string, method: string, body?: object) {
    const target = new URL(`/v1/settings/${route}`, runtime.url);
    const response = await fetch(target, {
      method,
      headers: { Origin: target.origin, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as {
      servers: { name: string; selectionRevision: string }[];
    };
  }
  async function selectServer(url: URL) {
    await settings('mcp/connection', 'PUT', { server: 'desk', url: url.href });
    const { servers } = await settings('mcp', 'GET');
    const revision = servers.find(({ name }) => name === 'desk')!.selectionRevision;
    await settings('mcp/selection', 'PUT', { server: 'desk', revision, selected: true });
  }
  return {
    call,
    declared,
    selectServer,
    /** The same tool used outside a call, as a typed turn does. */
    unspoken: async (name: string, args: JsonValue) =>
      (await runtime.tools.invoke(name, args)).text,
    audio: () => client(runtime.url, cleanup),
    close() {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

const submit = (agent: string) => ({
  agent,
  prompt: 'Ask for the version',
  idempotency_key: agent,
});

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} is told to search MCP after naming a session as an agent and then reaches it`, async () => {
    const server = sessionServer();
    const s = voice(adapter, server.url);
    try {
      await s.audio();
      const offered = s.declared('agent_submit');
      expect(offered.description).toContain('not a configured agent');
      const schema = (offered['parameters'] ?? offered['parametersJsonSchema']) as {
        properties: { agent: object };
      };
      expect(schema.properties.agent).toMatchObject({
        anyOf: [{ type: 'string', enum: ['worker'] }, { type: 'null' }],
      });
      expect(schema.properties.agent).not.toHaveProperty('type');

      const refused = await s.call('agent_submit', submit('team-main'));
      expect(refused.status).toBe('failed');
      expect(refused.result).toMatchObject({
        error:
          'Unknown agent: team-main. Configured agents: worker. Nothing was sent. The name can also be a session or service of an MCP server: search with mcp_list and mcp_discover before you say that it cannot be reached.',
      });

      await s.call('mcp_discover', { server: 'desk', cursor: null, tools: ['ask_session'] });
      const sent = await s.call('mcp_call', {
        name: 'desk__ask_session',
        arguments: '{"session":"team-main"}',
      });
      expect(JSON.stringify(sent)).toContain('Version 2 is running.');
      expect(server.calls).toEqual([{ session: 'team-main' }]);

      expect((await s.call('agent_submit', submit('worker'))).status).toBe('succeeded');
    } finally {
      s.close();
      server.stop();
    }
  });

  test(`${adapter} names no MCP search without an MCP server`, async () => {
    const s = voice(adapter);
    try {
      await s.audio();
      expect(await s.call('agent_submit', submit('team-main'))).toMatchObject({
        status: 'failed',
        result: { error: 'Unknown agent: team-main. Configured agents: worker' },
      });
    } finally {
      s.close();
    }
  });
}

test('names no MCP search when the model is offered only a part of it', async () => {
  const server = sessionServer();
  const tools = '[profile.tools]\nenabled=["agent_submit", "mcp_discover"]\n';
  const s = voice('gpt-live', server.url, tools);
  try {
    await s.audio();
    expect(await s.call('agent_submit', submit('team-main'))).toMatchObject({
      result: { error: 'Unknown agent: team-main. Configured agents: worker' },
    });
  } finally {
    s.close();
    server.stop();
  }
});

test('names no MCP search for a server that was selected after the call started', async () => {
  const server = sessionServer();
  const s = voice('gpt-live');
  try {
    await s.audio();
    await s.selectServer(server.url);
    expect(await s.call('agent_submit', submit('team-main'))).toMatchObject({
      result: { error: 'Unknown agent: team-main. Configured agents: worker' },
    });
  } finally {
    s.close();
    server.stop();
  }
});

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} reports the agent name before placeholders in other fields`, async () => {
    const server = sessionServer();
    const s = voice(adapter, server.url);
    const placeholders = { resume_task_id: 'string', working_folder: 'string' };
    try {
      await s.audio();
      const unknown = await s.call('agent_submit', { ...submit('team-main'), ...placeholders });
      expect(JSON.stringify(unknown.result)).toContain('Unknown agent: team-main.');
      expect(JSON.stringify(unknown.result)).toContain('search with mcp_list and mcp_discover');

      for (const agent of ['worker', null])
        expect(
          await s.call('agent_submit', { ...submit('worker'), agent, resume_task_id: 'string' }),
        ).toMatchObject({
          result: {
            error:
              'Invalid resume_task_id. Nothing was sent. Pass null for a new task, or the ID of the task to continue.',
          },
        });
    } finally {
      s.close();
      server.stop();
    }
  });
}

test('GPT-Live client delegation gets the same next step for a name that is no agent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-agent-names-'));
  const server = sessionServer();
  const peer = gptPeer();
  const answered = Promise.withResolvers<string>();
  writeFileSync(
    join(root, 'mcp.toml'),
    `config_version=1\n[servers.desk]\ntransport="http"\nurl="${server.url}"\n`,
  );
  writeFileSync(
    join(root, 'config.toml'),
    `config_version=1
[profile]
prompt="Test assistant"
[profile.tools]
enabled=["agent_submit", "mcp_list", "mcp_discover"]
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test-live"
delegation="client"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1/v1"
[profile.agent_jobs]
agents=["worker"]
[profile.agents.worker]
backend="scripted"
`,
  );
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    {
      liveSockets: peer.factory,
      agents: {
        backends: new Map([
          [
            'scripted',
            ({ id }) => ({ backend: new FakeAgent(id), connect: () => Promise.resolve() }),
          ],
        ]),
      },
      dispatcherModel: {
        turn(turn): Promise<ModelStep> {
          const result = turn.exchanges[0]?.results[0];
          if (result) answered.resolve(result.text);
          return Promise.resolve(
            result
              ? { text: '', finish: 'stop', toolCalls: [] }
              : {
                  text: '',
                  finish: 'tools',
                  toolCalls: [{ name: 'agent_submit', input: submit('team-main') }],
                },
          );
        },
      },
    },
  );
  const cleanup: (() => void)[] = [];
  try {
    await client(runtime.url, cleanup);
    peer.receive({
      type: 'session.input_transcript.delta',
      delta: 'Ask team main for the version.',
      start_ms: 0,
      end_ms: 200,
    });
    peer.receive({
      type: 'session.delegation.created',
      delegation: { id: 'names', target: 'client' },
      offset_ms: 1000,
    });
    expect(await answered.promise).toContain('search with mcp_list and mcp_discover');
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    server.stop();
    rmSync(root, { force: true, recursive: true });
  }
});

test('names the MCP search outside a call as well', async () => {
  const server = sessionServer();
  const s = voice('gpt-live', server.url);
  try {
    expect(await s.unspoken('agent_submit', submit('team-main'))).toContain(
      'search with mcp_list and mcp_discover',
    );
  } finally {
    s.close();
    server.stop();
  }
});
