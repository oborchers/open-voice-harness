/** With the canvas preview off, OVH is what it was before the canvas: no route, tool or context. */
import { afterEach, expect, test } from 'bun:test';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { rpc } from './mcp-helper';
import { cleanup, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

// A change that adds a canvas surface adds its entry to one of these three lists.
const routes = [
  ['GET', '/canvas'],
  ['GET', '/v1/canvas'],
  ['POST', '/v1/canvas/commands'],
  ['GET', '/v1/decisions'],
  ['POST', '/v1/decisions'],
  ['POST', '/v1/documents'],
  ['POST', '/v1/sessions/report'],
] as const;
const tools = [
  'canvas',
  'decision_put',
  'decision_read',
  'decision_report',
  'document_put',
  'document_finish',
  'session_report',
];
/** What only the canvas would put into a call: its tool names, instructions and context. */
const context = /canvas|decision_|\bdec_|document_put|document_finish|session_report/i;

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
    async setting() {
      return (await request('GET', '/v1/settings/canvas')).json();
    },
    async routeAnswers() {
      return Promise.all(
        routes.map(async ([method, path]) => {
          const response = await request(method, path, method === 'POST' ? {} : undefined);
          const { code } = (await response.json()) as { code?: string };
          return [method, path, response.status, code];
        }),
      );
    },
    async listed() {
      const { result } = await rpc(app.url, 'tools/list');
      return (result['tools'] as { name: string }[]).map(({ name }) => name);
    },
    async stale(name: string) {
      const { result } = await rpc(app.url, 'tools/call', { name, arguments: {} });
      return [name, result['isError'], result['structuredContent']];
    },
  };
}

const allOff = routes.map(([method, path]) => [method, path, 404, 'canvas_off']);

async function expectOff(server: ReturnType<typeof serve>) {
  expect(await server.setting()).toEqual({ enabled: false });
  expect(await server.routeAnswers()).toEqual(allOff);
  expect(await server.listed()).toEqual(mcpTools);
  for (const name of tools)
    expect(await server.stale(name)).toEqual([
      name,
      true,
      { code: 'canvas_off', error: 'Canvas preview is off' },
    ]);
}

test('a fresh installation has the canvas preview off', async () => {
  await expectOff(serve(workspace()));
});

test('the switch survives a restart in both positions', async () => {
  const options = workspace();
  const first = serve(options);
  await first.preview(true);
  // Nothing of the canvas is built yet: on, its routes are unknown rather than off.
  expect(await first.routeAnswers()).toEqual(
    routes.map(([method, path]) => [method, path, 404, undefined]),
  );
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

interface Declared {
  name: string;
}
function offered(server: ReturnType<typeof serve>, adapter: 'gpt' | 'gemini'): string[] {
  if (adapter === 'gemini') {
    const setup = server.google.frames.find((frame) => frame.setup)!.setup!;
    return (setup.tools as Declared[]).map(({ name }) => name);
  }
  const started = server.openai.requests.find((frame) => frame['type'] === 'session.start') as {
    session: { delegation: { responses: { tools: Declared[] } } };
  };
  return started.session.delegation.responses.tools.map(({ name }) => name);
}

test.each(['gpt', 'gemini'] as const)(
  '%s: switching off during a call leaves the call and takes everything of the canvas',
  async (adapter) => {
    const server = serve(workspace(adapter === 'gpt' ? gpt : gemini), adapter);
    await server.preview(true);
    const { ws } = await client(server.app.url, cleanup);
    await server.preview(false);
    await expectOff(server);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(offered(server, adapter)).toEqual(voiceTools);
    const sent = adapter === 'gpt' ? server.openai.requests : server.google.frames;
    expect(JSON.stringify(sent)).not.toMatch(context);
  },
);
