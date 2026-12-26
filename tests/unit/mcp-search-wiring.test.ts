/** How a search loads what is missing and how the server connects it to a call. */
import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { JsonValue } from '@ovh/core/contracts';
import { McpSearch } from '../../packages/tools/src/mcp-search';
import type { McpToolsPort } from '../../packages/tools/src/mcp-tools-port';
import type { McpRoutes } from '../../packages/tools/src/mcp-routes';
import {
  agentAdapters,
  voiceMcpReload,
} from '../../packages/server/src/bootstrap/conversation/settings';
import { resolvedLive } from '../live/configured-adapter';

function search(
  unloaded: string[],
  read: (name: string) => Promise<JsonValue | undefined>,
  elapsed = false,
) {
  const servers = new Map(
    unloaded.map((name) => [name, { source: { name }, status: 'idle', grantStatus() {} }]),
  );
  const port = {
    servers,
    unloaded: () => unloaded,
    available: (name: string) => servers.get(name),
    list: () => unloaded.map((name) => ({ name, status: 'idle' })),
    runtime: {
      scheduler: {
        after: (_ms: number, work: () => void) => {
          if (elapsed) work();
          return () => {};
        },
      },
    },
    completeCatalogs: new Set(),
    results: { pack: (value: JsonValue) => value },
  } as unknown as McpToolsPort;
  const routes = {
    read: (server: { source: { name: string } }) => read(server.source.name),
    disclose: () => undefined,
    keep() {},
    serverRoutes: () => new Map(),
  } as unknown as McpRoutes;
  return new McpSearch(port, routes);
}

test('without a loader a search reads the missing catalogs itself', async () => {
  const read: string[] = [];
  const found = search(['desk'], (name) => {
    read.push(name);
    return Promise.resolve(undefined);
  });
  expect(await found.find({ query: 'note' })).toMatchObject({
    total: 0,
    servers: [{ name: 'desk', status: 'idle' }],
  });
  expect(read).toEqual(['desk']);
});

test('a catalog that fails to load does not fail the search', async () => {
  const found = search(['desk'], () => Promise.reject(new Error('unreachable')));
  expect(await found.find({ query: '' })).toMatchObject({ status: 'ready', total: 0 });
});

test('an unknown server is unavailable, and an interrupted search stops waiting', async () => {
  const found = search(['desk'], () => new Promise(() => {}));
  expect(await found.find({ query: 'note', server: 'absent' })).toEqual({ status: 'unavailable' });
  const stopped = new AbortController();
  const pending = found.find({ query: 'note' }, stopped.signal);
  stopped.abort(new Error('interrupted'));
  expect(pending).rejects.toThrow('interrupted');
});

test('a catalog that arrives after the wait is still offered to the running call', async () => {
  const catalog = Promise.withResolvers<undefined>();
  const found = search(['desk'], () => catalog.promise, true);
  const offered: string[][] = [];
  found.onFound((names) => {
    offered.push(names);
    return Promise.resolve(new Set<string>());
  });
  expect(await found.find({ query: 'note', server: 'desk' })).toMatchObject({
    servers: [{ name: 'desk', status: 'loading' }],
  });
  const before = offered.length;
  catalog.resolve(undefined);
  await Bun.sleep(0);
  expect(offered.length).toBe(before + 1);
});

test('agents read MCP results and pages through the shared client', () => {
  const asked: unknown[] = [];
  const { mcpStatus } = agentAdapters({
    mcp: {
      openTasks: (offset: number) => asked.push(['open', offset]),
      read: (id: string, offset: number) => asked.push(['read', id, offset]),
    },
  } as never);
  mcpStatus!.open(1);
  mcpStatus!.read('call_1', 2);
  expect(asked).toEqual([
    ['open', 1],
    ['read', 'call_1', 2],
  ]);
});

test('connected tools stay out of an offer without room for them', () => {
  const loaded = {
    config: effectiveConfig(
      [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
      false,
    ),
    home: '/example/home',
    cwd: '/example/work',
  };
  const { profile } = loaded.config.values;
  const fake = resolvedLive(profile);
  const resolved = { ...fake, capabilities: { ...fake.capabilities, instructionLimit: 2000 } };
  const offered = [{ name: 'desk__ask', description: 'Ask.', parameters: {} }];
  const room = { exceeded: false };
  let broken = false;
  const services = {
    voiceTools: {
      room,
      hostedTools: [],
      definitions: () => offered,
      connected: () => true,
      instructions: () => {
        if (broken) throw new Error('rules unreadable');
        return [{ source: 'rules', text: 'word '.repeat(4000) }];
      },
      named: (tools: unknown) => tools,
    },
    mcp: {
      serverFor: () => 'desk',
      catalog: () => [{ name: 'ask', qualifiedName: 'desk__ask' }],
      taskClient: () => undefined,
      onFound() {},
    },
    mcpCatalogs: { onChanged() {}, loadMissing() {} },
  };
  const provider = {
    profile: () => profile,
    resolved: () => resolved,
    admitted: (tools: unknown) => tools,
    toolOffer: () => undefined,
    onRefused() {},
    current: () => ({}),
    adapter: { subscribe: () => () => {} },
  };
  const voice = voiceMcpReload(provider as never, services as never, loaded, () => false);
  const direct = () => voice.mcpStatus('desk', true).tools![0]!.direct;
  expect(direct()).toBe('unavailable');
  broken = true;
  expect(direct).toThrow('rules unreadable');
  // What the connection started without stays out until the next one.
  room.exceeded = true;
  expect(direct()).toBe('unavailable');
});
