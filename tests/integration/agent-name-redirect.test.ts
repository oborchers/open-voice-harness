import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import type { ExternalInput, JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider as gptPeer } from './live-tool-helper';
import { classicDiscovery } from './mcp-helpers';

type Adapter = 'gpt-live' | 'gemini-live';
type Outcome = { status: string; result: JsonValue };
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
  return {
    call,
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
  test(`${adapter} finds a session that it named as an agent with one search and reaches it`, async () => {
    const server = sessionServer();
    const s = voice(adapter, server.url);
    try {
      await s.audio();
      expect(await s.call('agent_submit', submit('team-main'))).toMatchObject({
        status: 'failed',
        result: { error: 'Unknown agent: team-main. Configured agents: worker' },
      });

      const found = await s.call('mcp_discover', { query: 'ask session' });
      expect(found.result).toMatchObject({
        total: 1,
        hits: [{ name: 'desk__ask_session', server: 'desk', call: 'direct' }],
        servers: [{ name: 'desk', status: 'ready', tools: 1 }],
      });
      const sent = await s.call('desk__ask_session', { session: 'team-main' });
      expect(JSON.stringify(sent)).toContain('Version 2 is running.');
      expect(server.calls).toEqual([{ session: 'team-main' }]);

      expect((await s.call('agent_submit', submit('worker'))).status).toBe('succeeded');
    } finally {
      s.close();
      server.stop();
    }
    // The fixture confirms no tool update, so GPT-Live waits out each acknowledgment.
  }, 20_000);

  test(`${adapter} reports the agent name before placeholders in other fields`, async () => {
    const server = sessionServer();
    const s = voice(adapter, server.url);
    const placeholders = { resume_task_id: 'string', working_folder: 'string' };
    try {
      await s.audio();
      const unknown = await s.call('agent_submit', { ...submit('team-main'), ...placeholders });
      expect(JSON.stringify(unknown.result)).toContain('Unknown agent: team-main.');

      for (const agent of ['worker', null])
        expect(
          await s.call('agent_submit', { ...submit('worker'), agent, resume_task_id: 'string' }),
        ).toMatchObject({
          result: {
            error:
              'Invalid resume_task_id. Nothing was sent. Omit resume_task_id for a new task, or pass the ID of the task to continue.',
          },
        });
    } finally {
      s.close();
      server.stop();
    }
  });
}
