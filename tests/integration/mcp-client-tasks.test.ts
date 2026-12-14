import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { ConversationSelection, SessionId } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import fixture from '../fixtures/mcp-tasks.json';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const answer = 'Use the debug build.';
const acknowledgement = 'Question sent.';
const taskId = 'research-question';
const time = '2026-12-14T08:00:00+00:00';
const base = { taskId, createdAt: time, lastUpdatedAt: time };
const askInput = { name: 'research', text: 'Which build?' };

type State = 'working' | 'completed' | 'cancelled' | 'expired';
function taskServer() {
  let state: State = 'working';
  let loseReceipt = false;
  const calls: unknown[] = [];
  const requests: { method: string; at: number }[] = [];
  const listener = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { id, method, params } = (await request.json()) as {
        id: number;
        method: string;
        params: {
          name?: string;
          arguments?: unknown;
          taskId?: string;
          _meta: Record<string, unknown>;
        };
      };
      const success = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
      const error = (code: number, message: string) =>
        Response.json({ jsonrpc: '2.0', id, error: { code, message } });
      requests.push({ method, at: Date.now() });
      expect(request.headers.get('mcp-protocol-version')).toBe(fixture.protocolVersion);
      expect(request.headers.get('mcp-method')).toBe(method);
      expect(params._meta['io.modelcontextprotocol/protocolVersion']).toBe(fixture.protocolVersion);
      if (method === 'server/discover')
        return success({
          resultType: 'complete',
          supportedVersions: [fixture.protocolVersion],
          capabilities: { tools: {}, ...fixture.clientCapabilities },
        });
      if (method === 'tools/list')
        return success({
          resultType: 'complete',
          tools: [
            {
              name: 'ask_session',
              description: 'Ask a session',
              inputSchema: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'text'],
                properties: {
                  name: { type: 'string' },
                  text: { type: 'string' },
                  request_id: { type: 'string' },
                },
              },
            },
          ],
        });
      expect(params._meta['io.modelcontextprotocol/clientCapabilities']).toEqual(
        fixture.clientCapabilities,
      );
      expect(request.headers.get('mcp-name')).toBe(params.name ?? params.taskId!);
      if (method === 'tools/call') {
        calls.push(params.arguments);
        if (loseReceipt && calls.length === 1) return new Response(null, { status: 503 });
        return success({
          ...base,
          ...fixture.create,
          pollIntervalMs: 120,
          _meta: { ansage: acknowledgement },
        });
      }
      if (method === 'tasks/cancel') {
        state = 'cancelled';
        return success(fixture.cancelAcknowledgement);
      }
      if (state === 'expired') return error(-32602, 'Task not found');
      if (state === 'completed')
        return success({
          ...base,
          ...fixture.poll,
          status: state,
          result: {
            resultType: 'complete',
            content: [{ type: 'text', text: answer }],
            structuredContent: {
              id: taskId,
              name: 'research',
              answer,
              ansage: acknowledgement,
              done: true,
            },
          },
        });
      return success({ ...base, ...fixture.poll, status: state, pollIntervalMs: 180 });
    },
  });
  cleanup.push(() => {
    void listener.stop(true);
  });
  return {
    url: listener.url,
    calls,
    requests,
    set: (value: State) => {
      state = value;
    },
    loseReceipt: () => {
      loseReceipt = true;
    },
  };
}

function setup() {
  const options = workspace(`[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
transport="websocket"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`);
  const server = taskServer();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
url="${server.url}mcp"
`,
  );
  const launch = () => {
    const peer = provider();
    const runtime = start(options, { liveSockets: peer.factory });
    let open = true;
    const close = () => {
      if (open) runtime.close();
      open = false;
    };
    cleanup.push(close);
    return { peer, runtime, close };
  };
  return { ...launch(), launch, server };
}

type App = ReturnType<typeof setup>;
async function ask({ peer, runtime }: App) {
  await runtime.mcp.discover('sessions');
  const connection = await client(runtime.url, cleanup);
  const confirmation = peer.result('question');
  peer.call('question', 'mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify(askInput),
  });
  const { item } = await confirmation;
  const { external } = JSON.parse(item.output) as { external: { text: string } };
  return { connection, receipt: outcome(external) };
}

function notices(runtime: App['runtime'], id: SessionId) {
  return runtime.store.messages(id).filter((entry) => JSON.stringify(entry.data).includes(taskId));
}
function delivered(runtime: App['runtime'], id: SessionId) {
  const deferred = Promise.withResolvers<void>();
  const off = runtime.store.subscribe(() => {
    if (!notices(runtime, id).length) return;
    off();
    deferred.resolve();
  });
  cleanup.push(off);
  return deferred.promise;
}

for (const restart of [false, true]) {
  test(`MCP task replies exactly once in the original conversation after ${restart ? 'restart' : 'hangup'}`, async () => {
    const app = setup();
    const original = app.runtime.messages.ports.sessionId;
    const {
      connection: { ws, closed },
      receipt,
    } = await ask(app);
    expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId, acknowledgement } });
    expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(0);
    expect(
      outcome(await app.runtime.tools.invoke('mcp_tasks', { offset: 0 })).result,
    ).toMatchObject({
      tasks: [{ server: 'sessions', taskId, state: 'working', input: askInput }],
      nextOffset: null,
    });
    ws.send(JSON.stringify({ type: 'finish' }));
    await closed;
    const response = await fetch(app.runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'other-conversation' },
    });
    expect(response.status).toBe(200);
    const other = ((await response.json()) as ConversationSelection).conversation.sessionId;
    if (restart) app.close();
    const { runtime } = restart ? app.launch() : app;
    const done = delivered(runtime, original);
    app.server.set('completed');
    await done;
    expect(notices(runtime, original)).toHaveLength(1);
    expect(JSON.stringify(notices(runtime, original))).toContain(answer);
    expect(notices(runtime, other)).toHaveLength(0);
    expect(runtime.store.remoteMcp.pending(original)).toHaveLength(0);
    expect(app.server.calls).toHaveLength(1);
    expect(app.server.calls[0]).toMatchObject(askInput);
    expect((app.server.calls[0] as { request_id: string }).request_id).toMatch(/^call_/);
  });
}

for (const state of ['cancelled', 'expired'] as const) {
  test(`reports an MCP task as ${state}`, async () => {
    const app = setup();
    const { receipt } = await ask(app);
    const id = app.runtime.messages.ports.sessionId;
    const done = delivered(app.runtime, id);
    if (state === 'cancelled') {
      const { callId } = receipt.result as { callId: string };
      const cancellation = await app.runtime.tools.invoke('mcp_task_cancel', { call_id: callId });
      expect(outcome(cancellation).result).toEqual({ status: 'cancelled', taskId });
      expect(app.server.requests.map(({ method }) => method)).toContain('tasks/cancel');
    } else app.server.set('expired');
    await done;
    expect(JSON.stringify(notices(app.runtime, id))).toContain(state);
    expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
  });
}

test('lost MCP receipt is recovered after restart with identical arguments', async () => {
  const app = setup();
  app.server.loseReceipt();
  const { receipt } = await ask(app);
  expect(receipt.status).toBe('unknown');
  const id = app.runtime.messages.ports.sessionId;
  app.close();
  const next = app.launch();
  const done = delivered(next.runtime, id);
  app.server.set('completed');
  await done;
  expect(app.server.calls).toHaveLength(2);
  expect(app.server.calls[0]).toMatchObject(askInput);
  expect((app.server.calls[0] as { request_id: string }).request_id).toMatch(/^call_/);
  expect(app.server.calls[1]).toEqual(app.server.calls[0]);
  expect(notices(next.runtime, id)).toHaveLength(1);
});
