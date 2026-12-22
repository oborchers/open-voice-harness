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

test('warming shares one request and discovery consumes the cached page once', async () => {
  const { client, catalog } = fixture();
  const pending = Promise.withResolvers<typeof page>();
  const list = mock(() => pending.promise);
  client.listTools = list;
  catalog.warmCatalog();
  catalog.warmCatalog();
  const discovery = catalog.discover();
  pending.resolve(page);
  expect(await discovery).toBe(page);
  expect(list).toHaveBeenCalledTimes(1);
  expect(await catalog.discover()).toBe(page);
  expect(list).toHaveBeenCalledTimes(2);
});

test('invalidating an in-flight warm page makes discovery fetch the current catalog', async () => {
  const { client, catalog } = fixture();
  const pending = Promise.withResolvers<typeof page>();
  const current = { tools: [{ name: 'current', inputSchema: { type: 'object' as const } }] };
  const list = mock(() => Promise.resolve(current));
  list.mockImplementationOnce(() => pending.promise);
  client.listTools = list;
  catalog.warmCatalog();
  const discovery = catalog.discover();
  catalog.clear();
  pending.resolve(page);
  expect(await discovery).toBe(current);
  expect(list).toHaveBeenCalledTimes(2);
});

test('an unsupported warm response is discarded before discovery retries capabilities', async () => {
  const { client, catalog, list } = fixture();
  const capabilities = mock((): ReturnType<Client['getServerCapabilities']> => ({ tools: {} }));
  client.getServerCapabilities = capabilities;
  capabilities.mockImplementationOnce(() => ({}));
  catalog.warmCatalog();
  expect(await catalog.discover()).toBe(page);
  expect(list).toHaveBeenCalledTimes(1);
  expect(capabilities).toHaveBeenCalledTimes(2);
});

test('a failed warm response is discarded so discovery can recover', async () => {
  const { catalog, list } = fixture();
  list.mockImplementationOnce(() => Promise.reject(new Error('Connection lost')));
  catalog.warmCatalog();
  expect(await catalog.discover()).toBe(page);
  expect(list).toHaveBeenCalledTimes(2);
});

test('cancelling discovery leaves the shared warm request available to another reader', async () => {
  const { client, catalog } = fixture();
  const pending = Promise.withResolvers<typeof page>();
  const list = mock(() => pending.promise);
  client.listTools = list;
  catalog.warmCatalog();
  const abort = new AbortController();
  const discovery = catalog.discover(undefined, abort.signal);
  abort.abort(new Error('Reader cancelled'));
  expect(await discovery.catch((error: unknown) => error)).toEqual(new Error('Reader cancelled'));
  pending.resolve(page);
  expect(await catalog.discover()).toBe(page);
  expect(list).toHaveBeenCalledTimes(1);
});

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
