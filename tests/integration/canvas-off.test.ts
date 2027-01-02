/** With the canvas preview off, OVH is what it was before the canvas: no route, tool or context. */
import { afterEach, expect, test } from 'bun:test';
import type { ArtifactId, Snapshot } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { rpc } from './mcp-helper';
import { cleanup, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

// A change that adds a canvas surface adds its entry to one of these lists.
const routes = [
  ['GET', '/canvas'],
  ['GET', '/v1/canvas'],
  ['POST', '/v1/canvas/commands'],
  ['GET', '/v1/decisions'],
  ['POST', '/v1/decisions'],
  ['GET', '/v1/decisions/entries'],
  ['GET', '/v1/decisions/dec_00000000000000000000000001'],
  ['POST', '/v1/decisions/dec_00000000000000000000000001/answer'],
  ['POST', '/v1/decisions/dec_00000000000000000000000001/report'],
  ['POST', '/v1/decisions/dec_00000000000000000000000001/shown'],
  ['GET', '/v1/documents'],
  ['POST', '/v1/documents'],
  ['GET', '/v1/documents/doc_00000000000000000000000001'],
  ['POST', '/v1/documents/doc_00000000000000000000000001/finish'],
  ['POST', '/v1/sessions/report'],
] as const;
/** Each tool with arguments it would accept with the preview on, filled in when it is built. */
const tools: [string, Record<string, string>][] = [
  ['canvas', { action: 'list' }],
  ['decision_put', {}],
  ['decision_read', {}],
  ['decision_report', {}],
  ['document_put', {}],
  ['document_read', {}],
  ['document_finish', {}],
  ['session_report', {}],
];
/** Stored and streamed events of the canvas. */
const canvasEvent = /^(?:canvas|decision|document|session_report)\./;
/** What only the canvas would put into a call: its tool names, instructions and context. */
const context =
  /canvas|decision_|\bdec_|document_put|document_read|document_finish|session_report/i;

// The tools before the canvas. Neither list grows with a canvas tool while the preview is off.
const mcpTools = [
  'voice_status',
  'call_control',
  'notify',
  'ask',
  'messages/get',
  'messages/cancel',
  'file_upload',
  'file_download',
  'artifact_create',
  'artifact_read',
  'artifact_open',
  'artifact_edit',
  'artifact_delete',
  'agent_status',
  'agent_result',
  'agent_cancel',
];
const voiceTools = [
  'bash',
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'web_fetch',
  'skills_list',
  'skill_load',
  'artifact',
  'agent_list',
  'agent_start',
  'agent_submit',
  'agent_cancel',
  'answer',
  'recall',
  'status',
  'message_defer',
  'conversation_updates',
  'message_resume',
  'approval_mode',
  'call_control',
];

const gpt = `[profile]
prompt="Switch fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
`;
const gemini = `[profile]
prompt="Switch fixture"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-live-1"
`;

function serve(options: ReturnType<typeof workspace>, adapter: 'gpt' | 'gemini' = 'gpt') {
  const openai = provider();
  const google = geminiPeer();
  const app = start(options, {
    liveSockets: adapter === 'gpt' ? openai.factory : google.factory,
  });
  let open = true;
  const close = () => {
    if (open) app.close();
    open = false;
  };
  cleanup.push(close);
  const origin = new URL(app.url).origin;
  const request = (method: string, path: string, body?: unknown) =>
    fetch(new URL(path, app.url), {
      method,
      headers: { origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    app,
    close,
    openai,
    google,
    request,
    async preview(enabled: boolean) {
      const response = await request('PUT', '/v1/settings/canvas', { enabled });
      expect([response.status, await response.json()]).toEqual([200, { enabled }]);
    },
    async setting(): Promise<unknown> {
      return (await request('GET', '/v1/settings/canvas')).json();
    },
    async routeAnswers() {
      return Promise.all(
        routes.map(async ([method, path]) => {
          const response = await request(method, path, method === 'POST' ? {} : undefined);
          // A built route may answer with a page, so the body is read as text.
          return [method, path, response.status, await response.text()];
        }),
      );
    },
    async listed() {
      const { result } = await rpc(app.url, 'tools/list');
      return (result['tools'] as { name: string }[]).map(({ name }) => name);
    },
    async stale(name: string, input: Record<string, string>) {
      const { result } = await rpc(app.url, 'tools/call', { name, arguments: input });
      return [name, result['isError'], result['structuredContent']];
    },
  };
}

const off = { code: 'canvas_off', error: 'Canvas preview is off' };
const allOff = routes.map(([method, path]) => [method, path, 404, JSON.stringify(off)]);

async function expectOff(server: ReturnType<typeof serve>) {
  expect(await server.setting()).toEqual({ enabled: false });
  expect(await server.routeAnswers()).toEqual(allOff);
  expect(await server.listed()).toEqual(mcpTools);
  for (const [name, input] of tools)
    expect(await server.stale(name, input)).toEqual([name, true, off]);
}

test('a fresh installation has the canvas preview off', async () => {
  await expectOff(serve(workspace()));
});

test('with the preview off a new artifact leaves the canvas empty, also after switching on', async () => {
  const server = serve(workspace());
  const { session } = (await (await server.request('GET', '/v1/session')).json()) as Snapshot;
  const made = await rpc(server.app.url, 'tools/call', {
    name: 'artifact_create',
    arguments: { conversation_id: session.conversationId, title: 'Plan', text: 'Draft' },
  });
  expect(made.result['isError']).toBe(false);
  await server.preview(true);
  expect(await (await server.request('GET', '/v1/canvas')).json()).toMatchObject({ items: [] });
});

test('the canvas address is a page of the app only with the preview on', async () => {
  const server = serve(workspace());
  expect((await server.request('GET', '/canvas')).status).toBe(404);
  await server.preview(true);
  // Without a web build the app page answers 503, with one 200.
  expect([200, 503]).toContain((await server.request('GET', '/canvas')).status);
});

test('the switch survives a restart in both positions', async () => {
  const options = workspace();
  const first = serve(options);
  await first.preview(true);
  expect(JSON.stringify(await first.routeAnswers())).not.toContain('canvas_off');
  first.close();
  const second = serve(options);
  expect(await second.setting()).toEqual({ enabled: true });
  await second.preview(false);
  await expectOff(second);
  second.close();
  await expectOff(serve(options));
});

test('an unreadable saved switch stays off', async () => {
  const options = workspace();
  put(`${options.home}/state/canvas-preview.toml`, 'enabled = ');
  await expectOff(serve(options));
});

test('changing the switch needs a confirmation from the browser', async () => {
  const server = serve(workspace());
  const response = await fetch(new URL('/v1/settings/canvas', server.app.url), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  expect(response.status).toBe(403);
  expect(await server.setting()).toEqual({ enabled: false });
});

/** The stream of the browser after a cursor, up to the marker that the test logged last. */
async function streamed(server: ReturnType<typeof serve>, after: number): Promise<string> {
  const response = await server.request('GET', `/v1/events?after=${after}`);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('event: test.marker'))
    text += decoder.decode((await reader.read()).value, { stream: true });
  await reader.cancel();
  return text;
}

test('the event stream holds events of the working folder only while the preview is on', async () => {
  const server = serve(workspace());
  await server.preview(true);
  const { session, watermark } = (await (
    await server.request('GET', '/v1/session')
  ).json()) as Snapshot;
  const caller = { principal: 'operator', user: true };
  server.app.store.workspace.canvas.run(session.folder, caller, { action: 'open', ref: 'inbox' });
  server.app.store.recordEvent(session.id, 'test.marker', {});
  expect(await streamed(server, watermark)).toContain('event: canvas.changed');
  await server.preview(false);
  expect(await streamed(server, watermark)).not.toContain('canvas.changed');
});

test('deleting a text that never lay on the canvas says nothing about it', async () => {
  const server = serve(workspace());
  const { store } = server.app;
  const { session } = (await (await server.request('GET', '/v1/session')).json()) as Snapshot;
  const id = `art_${'0'.repeat(25)}1` as ArtifactId;
  store.artifacts.create(session.id, {
    id,
    title: 'Plan',
    text: '',
    changedBy: { kind: 'client', name: 'planner' },
  });
  const heard: string[] = [];
  store.workspace.subscribe((event) => heard.push(event.type));
  store.deleteArtifact(store.artifacts.get(session.id, id)!, 'user');
  expect(heard).toEqual([]);
});

interface Declared {
  name: string;
}
function offered(server: ReturnType<typeof serve>, adapter: 'gpt' | 'gemini'): string[] {
  if (adapter === 'gemini') {
    const setup = server.google.frames.filter((frame) => frame.setup).at(-1)!.setup!;
    return (setup.tools as Declared[]).map(({ name }) => name);
  }
  const started = server.openai.requests
    .filter((frame) => frame['type'] === 'session.start')
    .at(-1) as {
    session: { delegation: { responses: { tools: Declared[] } } };
  };
  return started.session.delegation.responses.tools.map(({ name }) => name);
}

/** A call of the model in a running call, with the tool's answer to it. */
async function voiceCall(
  server: ReturnType<typeof serve>,
  adapter: 'gpt' | 'gemini',
  name: string,
  input: Record<string, string>,
): Promise<string> {
  const id = `stale_${name}`;
  if (adapter === 'gemini') {
    const answer = server.google.result(id);
    server.google.call({ id, name, args: input });
    return JSON.stringify((await answer).response);
  }
  const answer = server.openai.result(id);
  server.openai.call(id, name, input);
  return (await answer).item.output;
}
const sent = (server: ReturnType<typeof serve>, adapter: 'gpt' | 'gemini'): object[] =>
  adapter === 'gpt' ? server.openai.requests : server.google.frames;

async function running(adapter: 'gpt' | 'gemini', enabled: boolean) {
  const server = serve(workspace(adapter === 'gpt' ? gpt : gemini), adapter);
  await server.preview(enabled);
  const { ws } = await client(server.app.url, cleanup);
  return { server, ws };
}

test.each(['gpt', 'gemini'] as const)(
  '%s: a call with the preview off gets nothing of the canvas',
  async (adapter) => {
    const { server } = await running(adapter, false);
    expect(offered(server, adapter)).toEqual(voiceTools);
    expect(JSON.stringify(sent(server, adapter))).not.toMatch(context);
  },
);

test.each(['gpt', 'gemini'] as const)(
  '%s: switching off during a call keeps the call and ends everything of the canvas',
  async (adapter) => {
    const { server, ws } = await running(adapter, true);
    await server.preview(false);
    const frames = sent(server, adapter).length;
    const events = server.app.store.watermark();
    // From here on nothing of the canvas reaches the model or the event stream.
    for (const [name, input] of tools)
      expect(await voiceCall(server, adapter, name, input)).not.toContain('succeeded');
    await expectOff(server);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    // What the model is still offered, from the last declaration the server sent.
    expect(offered(server, adapter)).toEqual(voiceTools);
    const later = sent(server, adapter).slice(frames);
    // The refused calls above name their tools, so only their own answers may.
    expect(
      JSON.stringify(later.filter((frame) => !JSON.stringify(frame).includes('stale_'))),
    ).not.toMatch(context);
    const types = server.app.store.events(events).map(({ type }) => type);
    expect(types.filter((type) => canvasEvent.test(type))).toEqual([]);
  },
);
