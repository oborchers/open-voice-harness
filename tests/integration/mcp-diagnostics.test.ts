import { rejects } from '../rejections';
import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { definition } from '@ovh/tools';
import { report, formatReport } from '@ovh/server';
import type { McpObservation } from '@ovh/core/contracts';
import { McpClient } from '../../packages/tools/src/mcp-client';
import { mcpRuntime } from '../../packages/server/src/platform/mcp-runtime';
import {
  classicDiscovery,
  cleanup,
  launch,
  outcome,
  put,
  workspace,
  stdioFixture,
  loaded,
} from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

function peer() {
  let expire = () => {};
  let mode = 'ok';
  const resumed = Promise.withResolvers<void>();
  const counts = { initialize: 0, list: 0, call: 0, get: 0 };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method === 'GET') {
        counts.get++;
        if (counts.get === 1)
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                expire = () => controller.close();
                controller.enqueue(new TextEncoder().encode('retry: 15\n\n'));
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          );
        if (counts.get === 2) {
          resumed.resolve();
          return new Response(null, { status: 404 });
        }
        return new Response(null, { status: 405 });
      }
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const message = (await request.json()) as {
        id?: number;
        method: string;
        params: { protocolVersion: string };
      };
      if (message.method === 'server/discover') return classicDiscovery(message.id!);
      if (message.id === undefined) return new Response(null, { status: 202 });
      const reply = (result: unknown) =>
        Response.json(
          { jsonrpc: '2.0', id: message.id, result },
          {
            headers: { 'Mcp-Session-Id': `fixture-session-secret-${counts.initialize}` },
          },
        );
      if (message.method === 'initialize') {
        counts.initialize++;
        return reply({
          protocolVersion: message.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'synthetic', version: '1' },
        });
      }
      if (message.method === 'tools/list') {
        counts.list++;
        return reply({
          tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }],
        });
      }
      counts.call++;
      if (mode === 'auth') return new Response('Bearer fixture-response-secret', { status: 401 });
      if (mode === 'timeout') return new Response(null, { status: 202 });
      if (mode === 'unknown')
        return new Response('Bearer fixture-response-secret', { status: 503 });
      return reply({ content: [{ type: 'text', text: 'fixture-content-secret' }] });
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  return {
    counts,
    url: server.url.href,
    expire: () => expire(),
    resumed: resumed.promise,
    mode: (value: string) => {
      mode = value;
    },
  };
}

test('idle session loss and real recovery appear in the offline report without status reads inventing attempts', async () => {
  const remote = peer();
  const opts = workspace();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"`,
  );
  const app = launch(opts);
  const invoke = async () =>
    outcome(await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }));
  await loaded(app, 'remote');
  expect((await invoke()).status).toBe('succeeded');
  const lost = Promise.withResolvers<void>();
  cleanup.push(
    app.store.subscribe((event) => {
      if (
        event.type === 'mcp.observation' &&
        (event.data as { reason?: string } | null)?.reason === 'session_expired'
      )
        lost.resolve();
    }),
  );
  remote.expire();
  await remote.resumed;
  await lost.promise;
  expect(app.mcp.list()).toMatchObject([{ status: 'idle' }]);
  expect(
    outcome(await app.tools.invoke('mcp_call', { name: 'remote__absent', arguments: '{}' })).status,
  ).toBe('unavailable');
  const before = app.store.events(0).filter(({ type }) => type === 'mcp.observation').length;
  const counts = { ...remote.counts };
  for (let i = 0; i < 3; i++) await app.tools.invoke('mcp_discover', { query: 'echo' });
  expect(remote.counts).toEqual(counts);
  expect(app.store.events(0).filter(({ type }) => type === 'mcp.observation')).toHaveLength(before);
  expect((await invoke()).status).toBe('succeeded');
  expect(remote.counts.call).toBe(2);
  expect(remote.counts.initialize).toBe(2);
  expect(remote.counts.list).toBe(2);

  const result = report(opts);
  expect(result.status).toBe('FAIL');
  expect(result.toolFailures.find(({ server }) => server === 'remote')).toMatchObject({
    server: 'remote',
    status: 'unavailable',
    delivery: 'not_sent',
  });
  expect(result.findings.some(({ check }) => check === 'tool_failure')).toBe(true);
  const allObservations = result.timeline.filter(({ type }) => type === 'mcp.observation');
  const observations = allObservations.filter(({ observations }) => !observations['httpMethod']);
  expect(
    allObservations.find(({ observations }) => observations['httpMethod'] === 'GET'),
  ).toMatchObject({
    observations: { code: 404, responseExcerpt: '' },
  });
  expect(observations.map(({ observations: data }) => data['reason'])).toEqual([
    'connecting',
    'connected',
    'catalog_requested',
    'catalog_received',
    'dispatch_started',
    'response_received',
    'session_expired',
    'not_sent',
    'connecting',
    'connected',
    'catalog_requested',
    'catalog_received',
    'dispatch_started',
    'response_received',
  ]);
  expect(observations[6]).toMatchObject({
    observations: {
      server: 'remote',
      transport: 'http',
      previousState: 'ready',
      state: 'idle',
      phase: 'transport',
      reason: 'session_expired',
      code: 404,
    },
  });
  expect(typeof observations[6]?.time).toBe('string');
  expect(result.findings.some(({ check }) => check === 'mcp_connection_failure')).toBe(false);
  expect(formatReport(result)).toContain('"delivery":"not_sent"');
  const encoded = JSON.stringify(observations);
  for (const secret of ['fixture-session-secret', 'fixture-content-secret', remote.url])
    expect(encoded).not.toContain(secret);
});

for (const [mode, reason] of [
  ['auth', 'auth_required'],
  ['timeout', 'timeout'],
  ['unknown', 'unknown'],
] as const) {
  test(`dispatch failure records ${reason} without claiming remote delivery`, async () => {
    const remote = peer();
    const opts = workspace();
    const events: McpObservation[] = [];
    const client = new McpClient(
      {
        name: 'remote',
        source: 'global',
        config: { transport: 'http', url: remote.url, timeout_ms: 100 },
      },
      {
        ...mcpRuntime(opts.cwd, join(opts.home, 'state')),
        observe: (event) => events.push(event),
      },
    );
    cleanup.push(() => client.close());
    await client.freshCatalog(new AbortController().signal);
    remote.mode(mode);
    await client.call('echo', {});
    expect(events.find((event) => event.phase === 'call' && event.reason === reason)).toMatchObject(
      { delivery: 'unknown' },
    );
    expect(remote.counts.call).toBe(1);
    expect(JSON.stringify(events)).not.toContain('fixture-response-secret');
  });
}

test('missing login is locally not sent and a failing observer cannot change connection behavior', async () => {
  const opts = workspace();
  const events: McpObservation[] = [];
  const client = new McpClient(
    {
      name: 'remote',
      source: 'global',
      config: {
        transport: 'http',
        url: 'http://127.0.0.1:1',
        bearer_token_env_var: 'MISSING_SYNTHETIC_TOKEN',
      },
    },
    {
      ...mcpRuntime(opts.cwd, join(opts.home, 'state')),
      environment: () => ({}),
      observe: (event) => {
        events.push(event);
        throw new Error('observer failure');
      },
    },
  );
  cleanup.push(() => client.close());
  expect(await client.call('echo', {})).toEqual({ status: 'needs auth', delivery: 'not_sent' });
  expect(
    events.find(({ phase, reason }) => phase === 'connect' && reason === 'auth_required'),
  ).toMatchObject({
    phase: 'connect',
    reason: 'auth_required',
    previousState: 'idle',
    state: 'needs auth',
  });
  expect(events.find(({ phase }) => phase === 'call')).toMatchObject({
    reason: 'auth_required',
    delivery: 'not_sent',
  });
});

test('stdio closure has no invented protocol code, and backoff and cancellation remain local', async () => {
  const opts = workspace();
  const events: McpObservation[] = [];
  const closed = Promise.withResolvers<void>();
  const client = new McpClient(
    {
      name: 'local',
      source: 'global',
      config: {
        transport: 'stdio',
        command: process.execPath,
        args: [stdioFixture, 'synthetic', '', 'close'],
      },
    },
    {
      ...mcpRuntime(opts.cwd, join(opts.home, 'state')),
      now: () => 1000,
      observe(event) {
        events.push(event);
        if (event.reason === 'connection_closed') closed.resolve();
        throw new Error('synthetic observer failure');
      },
    },
  );
  cleanup.push(() => client.close());
  await client.freshCatalog(new AbortController().signal);
  await client.call('echo', { text: 'synthetic' }, undefined, { callId: 'stdio-call' });
  await closed.promise;
  const closure = events.find(({ reason }) => reason === 'connection_closed');
  expect(closure).toMatchObject({
    transport: 'stdio',
    previousState: 'ready',
    state: 'unavailable',
  });
  expect(closure?.code).toBeUndefined();
  expect(closure?.errorClass).toBeUndefined();
  expect(events.some(({ reason }) => reason === 'catalog_changed')).toBe(true);
  expect(events.find(({ reason }) => reason === 'response_received')?.callId).toBe('stdio-call');
  expect(await client.call('echo', {}, undefined, { callId: 'backoff-call' })).toEqual({
    status: 'unavailable',
    delivery: 'not_sent',
  });
  expect(events.find(({ reason }) => reason === 'backoff')).toMatchObject({
    callId: 'backoff-call',
    delivery: 'not_sent',
  });
  const abort = new AbortController();
  abort.abort(new Error('synthetic cancellation'));
  await rejects(
    client.call('echo', {}, abort.signal, { callId: 'cancelled-call' }),
    'synthetic cancellation',
  );
  expect(events.find(({ reason }) => reason === 'cancelled')).toMatchObject({
    delivery: 'not_sent',
    callId: 'cancelled-call',
  });
  const timeout = new AbortController();
  timeout.abort(new DOMException('synthetic runner timeout', 'TimeoutError'));
  await rejects(
    client.call('echo', {}, timeout.signal, { callId: 'runner-timeout' }),
    'synthetic runner timeout',
  );
  expect(events.find(({ callId }) => callId === 'runner-timeout')).toMatchObject({
    reason: 'timeout',
    delivery: 'not_sent',
  });
  client.close();
  expect(events.at(-1)?.reason).toBe('client_closed');
});

test('pre-dispatch login refusal reaches the report under its exact invocation ID', async () => {
  const remote = peer();
  const opts = workspace();
  const app = launch(opts);
  const sessionId = app.store.events(0)[0]!.sessionId;
  const client = new McpClient(
    {
      name: 'remote',
      source: 'global',
      config: {
        transport: 'http',
        url: remote.url,
        bearer_token_env_var: 'SYNTHETIC_MISSING_TOKEN',
      },
    },
    {
      ...mcpRuntime(opts.cwd, join(opts.home, 'state')),
      environment: () => ({}),
      observe: (event) => app.store.recordEvent(sessionId, 'mcp.observation', event),
    },
  );
  cleanup.push(() => client.close());
  app.tools.register(
    definition('synthetic_action', 'Synthetic MCP action', {}),
    (_input, signal, context) => client.call('echo', {}, signal, { callId: context?.invocationId }),
  );
  const result = outcome(await app.tools.invoke('synthetic_action', {}, 'synthetic-invocation'));
  expect(result.status).toBe('needs auth');
  expect(result.result).toMatchObject({ delivery: 'not_sent' });
  const diagnostic = report(opts);
  expect(diagnostic.toolFailures[0]).toMatchObject({
    server: 'remote',
    status: 'needs auth',
    delivery: 'not_sent',
    affectsStatus: true,
  });
  expect(remote.counts.initialize).toBe(0);
  expect(remote.counts.call).toBe(0);
});

test('a tasks/get status read after session expiry reports session_expired under its call ID', async () => {
  const events: McpObservation[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const message = (await request.json()) as { id?: number; method: string };
      if (message.id === undefined) return new Response(null, { status: 202 });
      if (message.method === 'tasks/get') return new Response(null, { status: 404 });
      return Response.json(
        {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            supportedVersions: ['2026-07-28'],
            capabilities: { tools: {}, extensions: { 'io.modelcontextprotocol/tasks': {} } },
          },
        },
        { headers: { 'Mcp-Session-Id': 'fixture-session-secret' } },
      );
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  const opts = workspace();
  const client = new McpClient(
    {
      name: 'remote',
      source: 'global',
      config: { transport: 'http', url: server.url.href, diagnostic_context: true },
    },
    {
      ...mcpRuntime(opts.cwd, join(opts.home, 'state')),
      observe: (event) => events.push(event),
    },
  );
  cleanup.push(() => client.close());
  await client.freshCatalog(new AbortController().signal);
  const response = await client.getTask('task-1', new AbortController().signal, {
    callId: 'call_status',
  });
  expect(response).toEqual({ status: 'unavailable' });
  const task = events.filter(({ phase }) => phase === 'task');
  expect(task.map(({ reason }) => reason)).toEqual(['dispatch_started', 'session_expired']);
  expect(task[1]).toMatchObject({ delivery: 'unknown', callId: 'call_status' });
});
