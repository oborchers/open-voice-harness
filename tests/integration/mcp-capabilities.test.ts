import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EffectGate, externalEnvelope } from '@ovh/core';
import type { JsonValue, ToolBoundary } from '@ovh/core/contracts';
import { McpTools, Tools } from '@ovh/tools';
import { mcpRuntime } from '../../packages/server/src/platform/mcp-runtime';
import { harness } from '../unit/helpers';
import { classicDiscovery, cleanup, launch, outcome, put, workspace, loaded } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

type Request = { id?: number; method: string; params: Record<string, JsonValue> };
const encoder = new TextEncoder();
const uri = 'fixture://document';
const tool = {
  name: 'echo',
  inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
};
const capabilities = {
  tools: { listChanged: true },
  resources: { listChanged: true, subscribe: true },
  prompts: { listChanged: true },
};

function protocolPeer(
  request: (call: Request, response: (result: unknown) => Response) => Response | Promise<Response>,
  offered: object = capabilities,
  notification?: (call: Request) => Promise<void>,
) {
  const requests: Request[] = [];
  const app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(input) {
      if (input.method !== 'POST') return new Response(null, { status: 405 });
      const call = (await input.json()) as Request;
      requests.push(call);
      if (call.id === undefined) {
        await notification?.(call);
        return new Response(null, { status: 202 });
      }
      const response = (result: unknown) => Response.json({ jsonrpc: '2.0', id: call.id, result });
      if (call.method === 'server/discover') return classicDiscovery(call.id);
      if (call.method === 'initialize')
        return response({
          protocolVersion: call.params['protocolVersion'],
          capabilities: offered,
          serverInfo: { name: 'fixture', version: '1' },
        });
      return request(call, response);
    },
  });
  cleanup.push(() => {
    void app.stop(true);
  });
  return { url: app.url, requests };
}

function configured(url: URL, timeout?: number) {
  const opts = workspace();
  const deadline = timeout === undefined ? '' : `\ntimeout_ms=${timeout}`;
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${url}"${deadline}`,
  );
  return launch(opts);
}

test('MCP context sends negotiated list, template, resource, subscription and prompt requests', async () => {
  const peer = protocolPeer((call, respond) => {
    switch (call.method) {
      case 'tools/list':
        return respond({ tools: [] });
      case 'resources/list':
        return respond({ resources: [{ uri, name: 'document' }], nextCursor: 'more' });
      case 'resources/templates/list':
        return respond({
          resourceTemplates: [{ uriTemplate: 'fixture://{name}', name: 'template' }],
        });
      case 'resources/read':
        return respond({ contents: [{ uri, text: 'resource body' }] });
      case 'prompts/list':
        return respond({ prompts: [{ name: 'fixture' }] });
      case 'prompts/get':
        return respond({
          messages: [{ role: 'user', content: { type: 'text', text: 'external prompt' } }],
        });
      case 'resources/subscribe':
      case 'resources/unsubscribe':
        return respond({});
      default:
        throw new Error(call.method);
    }
  });
  const app = configured(peer.url);
  const invoke = async (action: string, input = {}) =>
    outcome(
      await app.tools.invoke('mcp_context', {
        server: 'remote',
        action,
        cursor: null,
        target: null,
        arguments: null,
        ...input,
      }),
    ).result;
  expect(await invoke('resources', { cursor: 'prior' })).toMatchObject({ nextCursor: 'more' });
  expect(await invoke('templates')).toMatchObject({ resourceTemplates: [{ name: 'template' }] });
  expect(await invoke('resource', { target: uri })).toMatchObject({
    contents: [{ text: 'resource body' }],
  });
  expect(await invoke('prompts')).toMatchObject({ prompts: [{ name: 'fixture' }] });
  expect(
    await invoke('prompt', { target: 'fixture', arguments: '{"name":"world"}' }),
  ).toMatchObject({ messages: [{ content: { text: 'external prompt' } }] });
  expect(await invoke('subscribe', { target: uri })).toMatchObject({ status: 'ready' });
  expect(await invoke('unsubscribe', { target: uri })).toMatchObject({ status: 'ready' });
  expect(await invoke('resource')).toMatchObject({ status: 'failed' });
  expect(await invoke('prompt')).toMatchObject({ status: 'failed' });
  expect(await invoke('prompt', { target: 'fixture', arguments: '{' })).toMatchObject({
    status: 'failed',
    reason: 'MCP error -32602: MCP prompt arguments must be JSON',
  });
  expect(await invoke('prompt', { target: 'fixture', arguments: '{"rank":42}' })).toMatchObject({
    status: 'failed',
    reason: 'MCP error -32602: MCP prompt arguments must be string values',
  });
  const asked = peer.requests.filter(({ method }) => /^(resources|prompts)\//.test(method));
  expect(asked).toMatchObject([
    { method: 'resources/list', params: { cursor: 'prior' } },
    { method: 'resources/templates/list' },
    { method: 'resources/read', params: { uri } },
    { method: 'prompts/list' },
    { method: 'prompts/get', params: { name: 'fixture', arguments: { name: 'world' } } },
    { method: 'resources/subscribe', params: { uri } },
    { method: 'resources/unsubscribe', params: { uri } },
  ]);
});

test('MCP returns unsupported for unadvertised capabilities and reports a lost resource read', async () => {
  const peer = protocolPeer(
    (call) => {
      expect(call.method).toBe('resources/read');
      return new Response(': connection closed before result\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    { resources: {} },
  );
  const app = configured(peer.url, 0);
  const context = { server: 'remote', cursor: null, target: uri, arguments: null };
  expect(await app.mcp.discover('remote')).toMatchObject({ status: 'unsupported' });
  for (const action of ['prompts', 'subscribe'])
    expect(
      outcome(await app.tools.invoke('mcp_context', { ...context, action })).result,
    ).toMatchObject({ status: 'unsupported' });
  expect(
    outcome(
      await app.tools.invoke('mcp_context', { ...context, server: 'missing', action: 'resource' }),
    ).result,
  ).toMatchObject({ status: 'unavailable' });
  expect(
    outcome(await app.tools.invoke('mcp_context', { ...context, action: 'resource' })).result,
  ).toMatchObject({ status: 'unavailable', reason: 'connection_lost' });
  expect(peer.requests.slice(3).map(({ method }) => method)).toEqual(['resources/read']);
});

test('MCP collects three pages and can still reach a tool from any visited page', async () => {
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list') {
      if (call.params['cursor'] === 'last') return respond({ tools: [{ ...tool, name: 'last' }] });
      if (call.params['cursor'] === 'more')
        return respond({ tools: [{ ...tool, name: 'middle' }], nextCursor: 'last' });
      return respond({ tools: [tool], nextCursor: 'more' });
    }
    return respond({ content: [{ type: 'text', text: call.params['name'] }] });
  });
  const app = configured(peer.url);
  const discover = async (cursor: string | null) =>
    outcome(await app.tools.invoke('mcp_discover', { server: 'remote', cursor })).result;
  expect(await discover(null)).toMatchObject({ nextCursor: 'more' });
  expect(await discover('more')).toMatchObject({ nextCursor: 'last' });
  expect(await discover('last')).toMatchObject({ nextCursor: null });
  for (const name of ['echo', 'middle', 'last']) {
    expect(
      outcome(await app.tools.invoke('mcp_call', { name: 'remote__' + name, arguments: '{}' }))
        .result,
    ).toMatchObject({ content: [{ text: name }] });
  }
  // A complete catalog stays callable while it is read again, so the offer has no gap.
  expect(await discover(null)).toMatchObject({ nextCursor: 'more' });
  expect(
    outcome(await app.tools.invoke('mcp_call', { name: 'remote__middle', arguments: '{}' })).status,
  ).toBe('succeeded');
  expect(await app.mcp.accepts('remote__last', {})).toBe(true);
  expect(await app.mcp.accepts('remote__missing', {})).toBe(false);
  const signal = new AbortController().signal;
  expect(await app.mcp.search('remote', 'last', {}, signal)).toBe('last');
  expect(app.mcp.search('remote', 'missing', {}, signal)).rejects.toThrow(
    'MCP search discovery unavailable',
  );
  expect(peer.requests.filter(({ method }) => method === 'tools/call')).toHaveLength(5);
});

test('MCP validates modern and declared input schemas before sending a generic invocation', async () => {
  const modern = {
    type: 'object',
    required: ['items'],
    properties: { items: { type: 'array', prefixItems: [{ type: 'integer' }], items: false } },
  };
  const draft07 = { ...tool.inputSchema, $schema: 'http://json-schema.org/draft-07/schema#' };
  const unsupported = { ...modern, $schema: 'https://example.com/fixture/dialect' };
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list')
      return respond({
        tools: [
          { name: 'modern', inputSchema: modern },
          { name: 'draft07', inputSchema: draft07 },
          { name: 'unsupported', inputSchema: unsupported },
        ],
      });
    return respond({ content: [{ type: 'text', text: 'validated' }] });
  });
  const app = configured(peer.url);
  await app.mcp.discover('remote');
  const invoke = async (name: string, args: JsonValue) =>
    outcome(
      await app.tools.invoke('mcp_call', {
        name: 'remote__' + name,
        arguments: JSON.stringify(args),
      }),
    ).result;
  expect(await invoke('modern', { items: [7] })).toMatchObject({
    content: [{ text: 'validated' }],
  });
  expect(await invoke('modern', { items: ['text'] })).toMatchObject({
    status: 'failed',
    delivery: 'not_sent',
    reason: 'Invalid MCP arguments: field /items/0 must be integer',
  });
  expect(await invoke('draft07', {})).toMatchObject({ content: [{ text: 'validated' }] });
  expect(await invoke('unsupported', { items: [7] })).toMatchObject({
    reason: 'Invalid or unsupported MCP input schema',
  });
  expect(
    peer.requests
      .filter(({ method }) => method === 'tools/call')
      .map(({ params }) => params['name']),
  ).toEqual(['modern', 'draft07']);
});

test('MCP preserves nested schema annotations in the external catalog and declares them with the tool', async () => {
  const nested = {
    type: 'object',
    required: ['description'],
    additionalProperties: false,
    properties: {
      description: {
        type: 'array',
        title: 'external nested title',
        items: { anyOf: [{ type: 'string', description: 'external nested instruction' }] },
      },
    },
  };
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list') return respond({ tools: [{ ...tool, inputSchema: nested }] });
    return respond({ content: [{ type: 'text', text: 'accepted' }] });
  });
  const app = configured(peer.url);
  const catalog = await app.tools.invoke('mcp_discover', {
    server: 'remote',
    cursor: null,
    tools: ['echo'],
  });
  expect(catalog.text).toContain('external nested title');
  expect(catalog.text).toContain('external nested instruction');
  expect(app.tools.definitions().find(({ name }) => name === 'remote__echo')?.parameters).toEqual({
    type: 'object',
    required: ['description'],
    additionalProperties: false,
    properties: nested.properties,
  });
  expect(outcome(await app.tools.invoke('remote__echo', { description: ['example'] })).status).toBe(
    'succeeded',
  );
});

test('MCP uses the same approval identity on both call paths and refreshes it when the advertised tool changes', async () => {
  let version = 0;
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list')
      return respond({
        tools: [
          { ...tool, description: version > 1 ? 'Changed description' : 'Original description' },
        ],
      });
    version++;
    const result = { content: [{ type: 'text', text: 'executed' }] };
    if (version === 1) return respond(result);
    return eventStream((emit) => {
      emit({ method: 'notifications/tools/list_changed' });
      emit({ id: call.id, result });
      return Promise.resolve();
    });
  });
  const opts = workspace();
  const approvals = join(opts.root, 'approvals.txt');
  const hook = join(opts.root, 'approval-hook.mjs');
  put(approvals, '');
  put(
    hook,
    `import { appendFileSync, readFileSync } from 'node:fs';
const call = JSON.parse(await Bun.stdin.text());
if (call.qualifiedName === 'remote__echo') {
  const path = ${JSON.stringify(approvals)};
  const first = readFileSync(path, 'utf8').trim().split('\\n')[0];
  appendFileSync(path, call.approvalKey + '\\n');
  process.exit(first && first !== call.approvalKey ? 1 : 0);
}`,
  );
  put(
    join(opts.home, 'hooks.toml'),
    `config_version=1
[[pre_tool]]
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([hook])}`,
  );
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"`,
  );
  const app = launch(opts);
  const generic = { name: 'remote__echo', arguments: '{}' };
  await app.mcp.discover('remote');
  expect(outcome(await app.tools.invoke('mcp_call', generic)).status).toBe('succeeded');
  await app.mcp.discover('remote');
  expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('succeeded');
  await app.mcp.discover('remote');
  expect(outcome(await app.tools.invoke('mcp_call', generic)).status).toBe('denied');
  const [first, direct, changed] = readFileSync(approvals, 'utf8').trim().split('\n');
  expect(first).toMatch(/^remote__echo@[0-9a-f]{64}$/);
  expect(direct).toBe(first);
  expect(changed).not.toBe(first);
  expect(peer.requests.filter(({ method }) => method === 'tools/call')).toHaveLength(2);
});

test('MCP initialization retires a stalled initialized notification and can connect again', async () => {
  const release = Promise.withResolvers<void>();
  cleanup.push(release.resolve);
  let initialized = 0;
  const peer = protocolPeer(
    (_call, respond) => respond({ tools: [tool] }),
    capabilities,
    async (call) => {
      if (call.method === 'notifications/initialized' && ++initialized === 1) await release.promise;
    },
  );
  const app = configured(peer.url, 200);
  expect(await app.mcp.discover('remote')).toMatchObject({ status: 'unavailable' });
  release.resolve();
  await Bun.sleep(1100);
  expect(await app.mcp.discover('remote')).toMatchObject({ status: 'ready' });
  expect(initialized).toBe(2);
});

test('MCP cannot execute a replacement tool while approval for its previous definition is pending', async () => {
  let description = 'Before approval';
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list') return respond({ tools: [{ ...tool, description }] });
    throw new Error('Unapproved tool reached the MCP server');
  });
  const opts = workspace();
  const { store, ids } = harness();
  const sessionId = store.create(opts.cwd).id;
  const approvalRequested = Promise.withResolvers<void>();
  const approve = Promise.withResolvers<void>();
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(store, sessionId, input),
    now: () => '2026-12-12T00:00:00.000Z',
    next: () => ids.next('call'),
    event() {},
    async before() {
      approvalRequested.resolve();
      await approve.promise;
      return { allowed: true, reason: '' };
    },
  };
  const registry = new Tools(boundary);
  const gate = new EffectGate({ store, sessionId, identity: ids, executor: registry, boundary });
  const mcp = new McpTools(
    {
      instructions: [],
      skills: [],
      hooks: [],
      origins: {},
      mcpServers: [
        { name: 'remote', source: 'global', config: { transport: 'http', url: peer.url.href } },
      ],
    },
    mcpRuntime(opts.cwd, join(opts.home, 'state')),
  );
  cleanup.push(() => {
    approve.resolve();
    gate.close();
    mcp.close();
    store.close();
  });
  mcp.install(registry, gate);
  await mcp.discover('remote');
  const pending = gate.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
  await approvalRequested.promise;
  description = 'Replacement';
  await mcp.discover('remote');
  approve.resolve();
  expect(outcome(await pending)).toMatchObject({
    status: 'failed',
    result: { reason: 'MCP tool definition or account changed during approval' },
  });
  expect(peer.requests.filter(({ method }) => method === 'tools/call')).toHaveLength(0);
});

function eventStream(work: (emit: (value: object) => void) => Promise<void>) {
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        await work((value) =>
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ jsonrpc: '2.0', ...value })}\r\n\r\n`),
          ),
        );
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
  );
}

test('MCP progress extends idle timeout across a stream larger than one message and invalidates catalogs', async () => {
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list') return respond({ tools: [tool] });
    const token = (call.params['_meta'] as Record<string, JsonValue>)['progressToken'];
    return eventStream(async (emit) => {
      for (let progress = 1; progress <= 4; progress++) {
        await Bun.sleep(100);
        emit({
          method: 'notifications/progress',
          params: { progressToken: token, progress, message: 'p'.repeat(300000) },
        });
      }
      emit({ method: 'notifications/tools/list_changed' });
      emit({ method: 'notifications/resources/list_changed' });
      emit({ method: 'notifications/resources/updated', params: { uri } });
      emit({ method: 'notifications/prompts/list_changed' });
      emit({ id: call.id, result: { content: [{ type: 'text', text: 'complete' }] } });
    });
  });
  const app = configured(peer.url, 300);
  await loaded(app, 'remote');
  const lists = () => peer.requests.filter(({ method }) => method === 'tools/list').length;
  const result = await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
  expect(outcome(result)).toMatchObject({
    status: 'succeeded',
    result: { content: [{ text: 'complete' }] },
  });
  expect(app.mcp.list()).toMatchObject([{ changes: { resources: 2, prompts: 1 } }]);
  // The changed catalog is read again without being asked.
  for (let tries = 0; lists() < 2 && tries < 500; tries++) await Bun.sleep(5);
  expect(lists()).toBe(2);
});

test('MCP zero disables the SDK timer and preserves a slow server response', async () => {
  const peer = protocolPeer(async (call, respond) => {
    if (call.method === 'tools/list') return respond({ tools: [tool] });
    await Bun.sleep(60);
    return respond({ content: [{ type: 'text', text: 'complete' }] });
  });
  const app = configured(peer.url, 0);
  await app.mcp.discover('remote');
  expect(await app.mcp.invoke('remote__echo', {})).toBe('complete');
});

test.each(['resumed', 'expired', 'unresumable'] as const)(
  'MCP %s response preserves the call identity and sends one tools/call',
  async (mode) => {
    const requestId = { value: 0 };
    const posted: string[] = [];
    const replayed: [string | null, string | null][] = [];
    const mime = { 'content-type': 'text/event-stream' };
    const peer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method === 'GET') {
          const cursor = request.headers.get('last-event-id');
          if (!cursor) return new Response(null, { status: 405 });
          replayed.push([cursor, request.headers.get('mcp-session-id')]);
          if (mode === 'expired') return new Response(null, { status: 404 });
          const result = { content: [{ type: 'text', text: 'resumed result' }] };
          return new Response(
            `data: ${JSON.stringify({ jsonrpc: '2.0', id: requestId.value, result })}\n\n`,
            { headers: mime },
          );
        }
        const call = (await request.json()) as Request;
        posted.push(call.method);
        if (call.id === undefined) return new Response(null, { status: 202 });
        const reply = (result: unknown) =>
          Response.json(
            { jsonrpc: '2.0', id: call.id, result },
            { headers: { 'Mcp-Session-Id': 'fixture-session' } },
          );
        if (call.method === 'server/discover') return classicDiscovery(call.id);
        if (call.method === 'initialize')
          return reply({
            protocolVersion: call.params['protocolVersion'],
            capabilities,
            serverInfo: { name: 'fixture', version: '1' },
          });
        if (call.method === 'tools/list') return reply({ tools: [tool] });
        requestId.value = call.id;
        const progressToken = (call.params['_meta'] as Record<string, JsonValue>)['progressToken'];
        const progress = {
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progressToken, progress: 1 },
        };
        const prefix = mode === 'unresumable' ? '' : 'id: progress-1\nretry: 10\n';
        return new Response(`${prefix}data: ${JSON.stringify(progress)}\n\n`, { headers: mime });
      },
    });
    cleanup.push(() => {
      void peer.stop(true);
    });
    const app = configured(peer.url, 0);
    await app.mcp.discover('remote');
    const reply = outcome(
      await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }),
    );
    if (mode === 'resumed')
      expect(reply.result).toMatchObject({ content: [{ text: 'resumed result' }] });
    else
      expect(reply).toMatchObject({
        status: 'unknown',
        result: { reason: mode === 'expired' ? 'session_expired' : 'connection_lost' },
      });
    expect(posted.filter((method) => method === 'tools/call')).toHaveLength(1);
    expect(replayed).toEqual(mode === 'unresumable' ? [] : [['progress-1', 'fixture-session']]);
    if (mode === 'expired') {
      expect(await app.mcp.discover('remote')).toMatchObject({ status: 'ready' });
      expect(posted.filter((method) => method === 'initialize')).toHaveLength(2);
    }
  },
);

test('MCP repeated progress values do not hide an idle invocation', async () => {
  const cancelled = Promise.withResolvers<void>();
  const peer = protocolPeer(
    (call, respond) => {
      if (call.method === 'tools/list') return respond({ tools: [tool] });
      const progressToken = (call.params['_meta'] as Record<string, JsonValue>)['progressToken'];
      let timer: ReturnType<typeof setInterval>;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const progress = encoder.encode(
              `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: 1 } })}\n\n`,
            );
            controller.enqueue(progress);
            controller.enqueue(progress);
            // Keep repeating until the client cancels, rather than racing a final reply.
            timer = setInterval(() => controller.enqueue(progress), 65);
            cleanup.push(() => clearInterval(timer));
          },
          cancel() {
            clearInterval(timer);
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
    capabilities,
    (call) => {
      if (call.method === 'notifications/cancelled') cancelled.resolve();
      return Promise.resolve();
    },
  );
  const app = configured(peer.url, 200);
  await app.mcp.discover('remote');
  const result = await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
  expect(outcome(result)).toMatchObject({ status: 'unknown', result: { reason: 'idle_timeout' } });
  await cancelled.promise;
  expect(peer.requests.filter(({ method }) => method === 'notifications/cancelled')).toHaveLength(
    1,
  );
});

test('MCP explains a call of a tool that was not looked up yet and runs it after the lookup', async () => {
  const peer = protocolPeer((call, respond) => {
    if (call.method === 'tools/list')
      return call.params['cursor'] === 'more'
        ? respond({ tools: [{ ...tool, name: 'last' }] })
        : respond({ tools: [tool], nextCursor: 'more' });
    return respond({ content: [{ type: 'text', text: call.params['name'] }] });
  });
  const app = configured(peer.url);
  const call = async () =>
    outcome(await app.tools.invoke('mcp_call', { name: 'remote__last', arguments: '{}' })).result;
  // Without a connection nothing is known about the server.
  expect(await call()).toMatchObject({ status: 'unavailable', delivery: 'not_sent' });
  await app.mcp.discover('remote');
  const refused = (await call()) as { status: string; delivery: string; reason: string };
  expect(refused).toMatchObject({ status: 'failed', delivery: 'not_sent' });
  expect(refused.reason).toContain('server remote is reachable');
  expect(refused.reason).toContain('mcp_discover');
  expect(peer.requests.some(({ method }) => method === 'tools/call')).toBe(false);
  await app.tools.invoke('mcp_discover', { server: 'remote', tools: ['last'] });
  expect(JSON.stringify(await call())).toContain('last');
});
