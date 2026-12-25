import { expect, mock, test } from 'bun:test';
import type { JsonValue } from '@ovh/core/contracts';
import { McpCatalog } from '../../packages/tools/src/mcp-catalog';
import type { McpReadPort } from '../../packages/tools/src/mcp-client-port';

type Client = Parameters<Parameters<McpReadPort['read']>[0]>[0];
const tools = [{ name: 'echo', inputSchema: { type: 'object' as const } }];
const page = { tools };

function fixture() {
  const list = mock(() => Promise.resolve(page));
  const client = {
    getServerCapabilities: () => ({ tools: {} }),
    listTools: list,
  } as unknown as Client;
  const port: McpReadPort = {
    connecting: undefined,
    status: 'ready',
    syncGrant: mock(() => {}),
    read: (work, signal) => {
      signal?.throwIfAborted();
      return work(client, signal ? { signal } : {});
    },
    observation: () => {},
    unreachable: () => undefined,
    redact: (value) => value as JsonValue,
  };
  return { client, port, list, catalog: new McpCatalog(port) };
}

test('fresh discovery stops when a server repeats its pagination cursor', async () => {
  const { client, catalog } = fixture();
  const list = mock(() => Promise.resolve({ tools, nextCursor: 'loop' }));
  client.listTools = list;
  expect(await catalog.freshCatalog(new AbortController().signal)).toEqual({
    status: 'failed',
    reason: 'MCP repeated cursor',
  });
  expect(list).toHaveBeenCalledTimes(2);
});
