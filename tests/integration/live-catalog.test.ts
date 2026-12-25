import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Tools, builtins, McpTools } from '@ovh/tools';
import { externalEnvelope } from '@ovh/core';
import { harness } from '../unit/helpers';
import { httpPeer, cleanup, workspace } from './mcp-helpers';
import { mcpRuntime } from '../../packages/server/src/platform/mcp-runtime';

async function liveCatalog() {
  const options = workspace();
  const peer = httpPeer({
    tools: [
      {
        name: 'echo',
        description: 'Echo a value',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
          additionalProperties: false,
        },
      },
    ],
  });
  const { store, ids } = harness();
  const sessionId = store.create('/test').id;
  cleanup.push(() => store.close());
  const tools = new Tools({
    envelope: (input) => externalEnvelope(store, sessionId, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
    event() {},
  });
  const profile = { live: { adapter: 'fake' }, budget: 4000, strings: {} };
  builtins(tools, profile, () => Promise.resolve(null));
  const mcp = new McpTools(
    {
      instructions: [],
      skills: [],
      hooks: [],
      origins: {},
      mcpServers: [
        { name: 'remote', source: 'global', config: { transport: 'http', url: peer.url } },
      ],
    },
    mcpRuntime(options.cwd, options.home),
  );
  cleanup.push(() => mcp.close());
  mcp.install(tools, { invoke: () => Promise.reject(new Error('No effects')) });
  await mcp.discover({ server: 'remote', query: 'echo' });
  return JSON.stringify(tools.definitions());
}

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
});
test('Live builtins and discovered MCP catalog match the pre-provider byte golden', async () => {
  expect(await liveCatalog()).toBe(
    JSON.stringify(JSON.parse(readFileSync('tests/fixtures/live-catalog.json', 'utf8'))),
  );
});

test('canonical-only MCP schemas use the generic call with canonical validation', async () => {
  const options = workspace();
  const peer = httpPeer();
  const { startTestRuntime: start } = await import('../fixtures/runtime');
  const { put } = await import('./mcp-helpers');
  const { join } = await import('node:path');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = start(options);
  cleanup.push(() => app.close());
  await app.mcp.load('remote');
  const direct = await app.tools.invoke('remote__unsupported', {});
  expect(JSON.parse(direct.text)).toMatchObject({ result: { delivery: 'not_sent' } });
  const wrapped = await app.tools.invoke('mcp_call', {
    name: 'remote__unsupported',
    arguments: '{}',
  });
  expect(JSON.parse(wrapped.text)).toMatchObject({ status: 'succeeded' });
  expect(await app.mcp.invoke('remote__unsupported', { either: true })).toMatchObject({
    status: 'failed',
  });
  expect(peer.counts.call).toBe(1);
});
