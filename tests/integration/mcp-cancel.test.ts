import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { McpObservation } from '@ovh/core/contracts';
import { McpClient } from '../../packages/tools/src/mcp-client';
import { mcpRuntime } from '../../packages/server/src/platform/mcp-runtime';
import fixture from '../fixtures/mcp-tasks.json';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/**
 * A July server routes a POST by its protocol version header, as the Python SDK does. A July
 * request is stateless and is cancelled by closing its response. Any other message takes the
 * sessionful path, which opens a session, refuses the message and ends the session at once.
 */
function julyServer() {
  const refused: number[] = [];
  const disconnected: string[] = [];
  const held = { called: Promise.withResolvers<void>(), stream: false, on: false };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { id, method, params } = (await request.json()) as {
        id?: number;
        method: string;
        params: { name?: string; taskId?: string };
      };
      if (!request.headers.has('mcp-protocol-version')) {
        const known = request.headers.has('mcp-session-id');
        refused.push(known ? 404 : 400);
        return new Response(known ? 'Session not found' : 'Missing session ID', {
          status: known ? 404 : 400,
          headers: known ? {} : { 'mcp-session-id': crypto.randomUUID() },
        });
      }
      if (id === undefined) return new Response(null, { status: 202 });
      const success = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
      if (method === 'server/discover')
        return success({
          supportedVersions: [fixture.protocolVersion],
          capabilities: { tools: {}, ...fixture.clientCapabilities },
        });
      if (method === 'tools/list')
        return success({ tools: [{ name: 'wait', inputSchema: { type: 'object' } }] });
      if (method === 'tasks/get')
        return success({
          ...fixture.poll,
          taskId: params.taskId,
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
          ttlMs: null,
          status: 'working',
        });
      if (!held.on) return success({ content: [{ type: 'text', text: 'done' }] });
      request.signal.addEventListener('abort', () => disconnected.push(method));
      held.called.resolve();
      if (!held.stream) return new Promise<Response>(() => {});
      return new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode(': waiting\n\n')),
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  cleanup.push(() => void server.stop(true));
  return { url: server.url.href, refused, disconnected, held };
}

/** A classic server keeps one session, which it can end. */
function classicServer() {
  const cancelled: { session: string | null; requestId: unknown }[] = [];
  const called = Promise.withResolvers<void>();
  const held = { on: false, ended: false };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const { id, method, params } = (await request.json()) as {
        id?: number;
        method: string;
        params: { requestId?: unknown };
      };
      const session = request.headers.get('mcp-session-id');
      if (method === 'server/discover')
        return Response.json({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: 'Method not found' },
        });
      if (method === 'notifications/cancelled')
        cancelled.push({ session, requestId: params.requestId });
      if (held.ended && session) return new Response('Session not found', { status: 404 });
      if (id === undefined) return new Response(null, { status: 202 });
      const success = (result: unknown) =>
        Response.json(
          { jsonrpc: '2.0', id, result },
          { headers: { 'mcp-session-id': 'classic-session' } },
        );
      if (method === 'initialize')
        return success({
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'classic', version: '1' },
        });
      if (method === 'tools/list')
        return success({ tools: [{ name: 'wait', inputSchema: { type: 'object' } }] });
      if (!held.on) return success({ content: [{ type: 'text', text: 'done' }] });
      called.resolve();
      return new Promise<Response>(() => {});
    },
  });
  cleanup.push(() => void server.stop(true));
  return { url: server.url.href, cancelled, called: called.promise, held };
}

function connect(url: string, timeout_ms = 30000) {
  const options = workspace();
  const events: McpObservation[] = [];
  const client = new McpClient(
    { name: 'remote', source: 'global', config: { transport: 'http', url, timeout_ms } },
    {
      ...mcpRuntime(options.cwd, join(options.home, 'state')),
      observe: (event) => events.push(event),
    },
  );
  cleanup.push(() => client.close());
  return { client, events };
}

/** Long enough for a message that was sent without a wait to reach the server. */
const delivered = () => Bun.sleep(50);

test('a signal that ends after its request was answered sends nothing to a July server', async () => {
  const server = julyServer();
  const { client, events } = connect(server.url);
  const ended = [new AbortController(), new AbortController(), new AbortController()];
  await client.freshCatalog(ended[0]!.signal);
  for (const { signal } of ended.slice(1))
    expect(await client.getTask('task', signal)).toMatchObject({ status: 'ok' });
  for (const controller of ended) controller.abort();
  await delivered();
  expect(server.refused).toEqual([]);
  expect(events.filter(({ reason }) => reason === 'session_expired')).toEqual([]);
});

test.each([
  ['before the server answers', false],
  ['while the server streams', true],
] as const)('a user cancellation %s closes the July request', async (_, stream) => {
  const server = julyServer();
  const { client, events } = connect(server.url);
  await client.freshCatalog(new AbortController().signal);
  server.held.on = true;
  server.held.stream = stream;
  const user = new AbortController();
  const call = client.call('wait', {}, user.signal);
  await server.held.called.promise;
  const other = new AbortController();
  const running = client.call('wait', {}, other.signal);
  await delivered();
  user.abort();
  await call.catch(() => {});
  await delivered();
  // Only the cancelled request is closed. The one beside it goes on.
  expect(server.disconnected).toEqual(['tools/call']);
  other.abort();
  await running.catch(() => {});
  await delivered();
  expect(server.disconnected).toEqual(['tools/call', 'tools/call']);
  expect(server.refused).toEqual([]);
  server.held.on = false;
  expect(await client.getTask('task', new AbortController().signal)).toMatchObject({
    status: 'ok',
  });
  // A cancellation is no fault of the connection.
  expect(events.filter(({ phase }) => phase === 'transport')).toEqual([]);
});

test.each([
  ['before the server answers', false],
  ['while the server streams', true],
] as const)('a timeout %s closes the July request', async (_, stream) => {
  const server = julyServer();
  const { client, events } = connect(server.url, 100);
  await client.freshCatalog(new AbortController().signal);
  server.held.on = true;
  server.held.stream = stream;
  expect(await client.call('wait', {})).toMatchObject({
    status: 'unknown',
    reason: 'idle_timeout',
  });
  await delivered();
  expect(server.disconnected).toEqual(['tools/call']);
  expect(server.refused).toEqual([]);
  expect(events.filter(({ phase }) => phase === 'transport')).toEqual([]);
});

test('a classic server with an ended session gets no cancellation of answered requests', async () => {
  const server = classicServer();
  const { client } = connect(server.url);
  const ended = [new AbortController(), new AbortController()];
  await client.freshCatalog(ended[0]!.signal);
  await client.call('wait', {}, ended[1]!.signal);
  server.held.ended = true;
  for (const controller of ended) controller.abort();
  await delivered();
  expect(server.cancelled).toEqual([]);
});

test('a classic server still receives the cancellation of a running call in its session', async () => {
  const server = classicServer();
  const { client } = connect(server.url);
  await client.freshCatalog(new AbortController().signal);
  server.held.on = true;
  const user = new AbortController();
  const call = client.call('wait', {}, user.signal);
  await server.called;
  user.abort();
  await call.catch(() => {});
  await delivered();
  expect(server.cancelled).toEqual([{ session: 'classic-session', requestId: expect.any(Number) }]);
});
