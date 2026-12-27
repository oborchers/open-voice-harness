import { statusArgs } from '../fixtures/tool-args';
import geminiModelList from '../fixtures/gemini-model-list.json';
import { afterEach, expect, test, spyOn } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createToken, report, start } from '@ovh/server';
import { FakeLive } from '@ovh/live';
import type {
  AudioWelcome,
  CodingAgentTokenResult,
  JsonValue,
  LiveAuthorization,
  LiveSettings,
  McpResultPage,
  McpSettings,
  SetupInput,
  WebRtcProvider,
  WebhookNoticeReceipt,
} from '@ovh/core/contracts';
import { LinuxKeychainUnavailable } from '../../packages/server/src/platform/secrets';
import { LiveCatalogError } from '../../packages/server/src/platform/provider';
import { client, geminiPeer, provider as toolGptPeer } from './live-tool-helper';
import { cleanup as mcpCleanup, httpPeer, put } from './mcp-helpers';
import { answer, taskServer, taskId } from './mcp-task-peer';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';

const cleanup: Array<() => void> = [];
const key = 'fixture-setup-key-sentinel';
afterEach(() => {
  cleanup.reverse().forEach((close) => close());
  cleanup.length = 0;
  for (const close of mcpCleanup.splice(0).reverse()) close();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-setup-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return { home: root, cwd: root, port: 0 };
}

function fixture(options = home(), overrides: NonNullable<Parameters<typeof start>[1]> = {}) {
  const keys = new Map<string, string>();
  const calls: string[] = [];
  const native = {
    get(_service: string, name: string) {
      return Promise.resolve(keys.get(name) ?? null);
    },
    set(_service: string, name: string, value: string) {
      keys.set(name, value);
      return Promise.resolve();
    },
    remove(_service: string, name: string) {
      keys.delete(name);
      return Promise.resolve();
    },
  };
  const ports: NonNullable<Parameters<typeof start>[1]> = {
    async liveModelGet(url: string, auth: LiveAuthorization) {
      expect(await auth.secret()).toBe(key);
      expect(url.includes(key)).toBe(false);
      calls.push(url);
      if (new URL(url).hostname === 'api.openai.com') {
        expect(auth).toMatchObject({ header: 'Authorization', prefix: 'Bearer ' });
        return { data: [{ id: 'gpt-live-1.2' }] };
      }
      expect(auth).toMatchObject({ header: 'x-goog-api-key' });
      return geminiModelList;
    },
    secrets: { native, service: 'ovh-test-setup' },
    ...overrides,
  };
  let runtime = start(options, ports);
  cleanup.push(() => runtime.close());
  function restart() {
    runtime.close();
    runtime = start(options, ports);
    return runtime;
  }
  const route = () => new URL('/v1/setup', runtime.url);
  const post = (
    provider: SetupInput['provider'] = 'gpt-live',
    headers?: Record<string, string>,
    value = key,
  ) =>
    fetch(route(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ provider, key: value }),
    });
  const profile = join(options.home, 'profiles/default/profile.toml');
  return { runtime, options, calls, keys, route, post, restart, profile };
}

function webRtcPeer(toolPeer?: ReturnType<typeof toolGptPeer>) {
  const sessions: object[] = [];
  const webRtc: WebRtcProvider = {
    create(session) {
      sessions.push(session);
      return Promise.resolve({
        id: 'fixture-call',
        answer: 'fixture-sdp-answer',
        attach: (events) => {
          if (toolPeer) return Promise.resolve(toolPeer.factory.open(events));
          queueMicrotask(() => events.open());
          return Promise.resolve({ send: () => true, close() {} });
        },
        close: () => Promise.resolve(),
      });
    },
  };
  return { webRtc, sessions };
}

function gptCall(base: string) {
  const socket = new WebSocket(new URL('/v1/audio', base.replace('http:', 'ws:')), 'ovh.audio.v1');
  cleanup.push(() => socket.close());
  const closed = new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
  return new Promise<{ ws: WebSocket; closed: Promise<void> }>((resolve, reject) => {
    let welcome: AudioWelcome;
    socket.onopen = () =>
      socket.send(
        JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
      );
    socket.onerror = () => reject(new Error('WebRTC control socket failed'));
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as { type: string };
      if (message.type === 'welcome') welcome = message as AudioWelcome;
      if (message.type === 'rtc.offer_requested')
        socket.send(
          JSON.stringify({
            type: 'webrtc_offer',
            clientGen: welcome.clientGen,
            providerGen: welcome.providerGen,
            playbackEpoch: welcome.playbackEpoch,
            sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n',
          }),
        );
      if (message.type === 'ready') resolve({ ws: socket, closed });
    };
  });
}

function mcpVoiceFixture(adapter: SetupInput['provider']) {
  const gpt = toolGptPeer();
  const rtc = webRtcPeer(gpt);
  const gemini = geminiPeer();
  const fixtureOptions = fixture(home(), {
    webRtc: rtc.webRtc,
    liveSockets: gemini.factory,
    liveHttp: gemini.factory.http,
    hasProgram: (name) => name === 'pi' || name === 'npx',
  });
  const isGpt = adapter === 'gpt-live';
  return {
    ...fixtureOptions,
    connect: (url: string) => (isGpt ? gptCall(url) : client(url, cleanup)),
    payloads: () =>
      isGpt ? rtc.sessions : gemini.frames.filter(({ setup }) => setup).map(({ setup }) => setup),
    async invoke(id: string, name: string, input: JsonValue) {
      if (!isGpt) {
        const reply = gemini.result(id);
        gemini.call({ id, name, args: input });
        return (await reply).response.output;
      }
      const reply = gpt.result(id);
      gpt.call(id, name, input);
      const { external } = JSON.parse((await reply).item.output) as { external: { text: string } };
      return JSON.parse(external.text) as { status: string; result: JsonValue };
    },
  };
}

function mcpSettingsApi(url: () => string) {
  const request = (route: string, method: string, body?: object) => {
    const target = new URL(`/v1/settings/${route}`, url());
    return fetch(target, {
      method,
      headers: { Origin: target.origin, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
  };
  const list = async () => (await (await request('mcp', 'GET')).json()) as McpSettings;
  return {
    request,
    list,
    async select(server: string) {
      const displayed = (await list()).servers.find(({ name }) => name === server)!;
      return request('mcp/selection', 'PUT', {
        server,
        revision: displayed.selectionRevision,
        selected: true,
      });
    },
    reload: (server: string) => request('mcp/reload-tools', 'POST', { server }),
    save: (server: string, address: string) =>
      request('mcp/connection', 'PUT', { server, url: address }),
    grant: (tools: { mcp_discover?: true; mcp_call?: true; status?: true }) =>
      request('capabilities', 'PUT', { tools }),
  };
}

async function finishCall(link: { ws: WebSocket; closed: Promise<void> }) {
  link.ws.send(JSON.stringify({ type: 'finish' }));
  await link.closed;
}

async function longResult(
  voice: ReturnType<typeof mcpVoiceFixture>,
  result: JsonValue,
): Promise<JsonValue> {
  let page = result as unknown as McpResultPage;
  const pages = [page.output];
  for (let index = 0; index < 10 && page.nextOffset !== null; index++) {
    const reply = await voice.invoke(
      `page-${index}`,
      'status',
      statusArgs(page.resultId, { offset: page.nextOffset }),
    );
    expect(reply.status).toBe('succeeded');
    page = reply.result as unknown as McpResultPage;
    pages.push(page.output);
  }
  expect(pages.length).toBeGreaterThan(2);
  expect(page.nextOffset).toBeNull();
  return JSON.parse(pages.join('')) as JsonValue;
}

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`fresh ${adapter} setup selects one server and uses its tools, pages and tasks in the next call`, async () => {
    const f = mcpVoiceFixture(adapter);
    let app = f.runtime;
    const api = mcpSettingsApi(() => app.url);
    const text = 'Complete tool output.\n'.repeat(3100) + 'Final line.';
    let expanded = false;
    const peer = taskServer({
      syncTool: () => (expanded ? { name: 'long_reply', text } : undefined),
    });
    const excluded = httpPeer();
    expect((await f.post(adapter)).status).toBe(200);
    const starter = readFileSync(f.profile, 'utf8');
    const original = app.messages.ports.sessionId;
    const first = await f.connect(app.url);
    expect(JSON.stringify(f.payloads()[0])).toContain('"name":"skills_list"');
    expect(JSON.stringify(f.payloads()[0])).not.toContain('"name":"mcp_call"');
    expect((await api.save('chosen', new URL('/mcp', peer.url).href)).status).toBe(200);
    expect((await api.save('excluded', excluded.url)).status).toBe(200);
    expect((await api.list()).servers.map(({ selected }) => selected)).toEqual([false, false]);
    expect((await api.reload('chosen')).status).toBe(404);
    expect((await api.select('chosen')).status).toBe(200);
    expect(await (await api.reload('chosen')).json()).toEqual({ status: 'denied' });
    expect(await (await api.grant({ mcp_discover: true })).json()).toMatchObject({ pending: true });
    expect((await api.list()).permissions).toMatchObject({ discover: 'pending', call: 'missing' });
    expect(f.payloads()).toHaveLength(1);
    await finishCall(first);
    expect(await (await api.request('capabilities/apply', 'POST', {})).json()).toMatchObject({
      pending: false,
    });
    if (adapter === 'gpt-live') {
      expect((await api.request('capabilities', 'PUT', { agents: { pi: true } })).status).toBe(200);
      expect((await api.request('agent-target', 'PUT', { agent: 'pi' })).status).toBe(200);
    }
    expect(await (await api.grant({ mcp_call: true })).json()).toMatchObject({
      pending: false,
      preferredAgent: adapter === 'gpt-live' ? 'pi' : null,
    });
    expect((await api.list()).permissions).toMatchObject({ discover: 'allowed', call: 'allowed' });
    expect(await (await api.reload('chosen')).json()).toMatchObject({
      status: 'ready',
      tools: [{ name: 'ask_session', generic: 'next-call' }],
    });
    expanded = true;
    expect(await (await api.reload('chosen')).json()).toMatchObject({
      status: 'ready',
      added: ['long_reply'],
    });
    expect(f.payloads()).toHaveLength(1);

    const second = await f.connect(app.url);
    const offer = JSON.stringify(f.payloads()[1]);
    for (const name of ['skills_list', 'mcp_discover', 'mcp_call', 'status'])
      expect(offer).toContain(`"name":"${name}"`);
    for (const name of ['mcp_auth', 'mcp_task_cancel', 'mcp_context'])
      expect(offer).not.toContain(`"name":"${name}"`);
    const reply = await f.invoke('long', 'mcp_call', {
      name: 'chosen__long_reply',
      arguments: '{}',
    });
    expect(reply.status).toBe('succeeded');
    expect(await longResult(f, reply.result)).toMatchObject({ content: [{ type: 'text', text }] });
    expect(peer.calls).toHaveLength(1);
    const task = await f.invoke('task', 'mcp_call', {
      name: 'chosen__ask_session',
      arguments: JSON.stringify({ name: 'fixture', text: 'Which build?' }),
    });
    expect(task).toMatchObject({ status: 'succeeded', result: { taskId } });
    const { callId } = task.result as { callId: string };
    expect(await f.invoke('tasks', 'status', statusArgs(null))).toMatchObject({
      status: 'succeeded',
      result: { mcp: { tasks: [{ server: 'chosen', taskId, state: 'working' }] } },
    });
    expect((await api.reload('excluded')).status).toBe(404);
    expect(excluded.counts.requests).toBe(0);
    await finishCall(second);
    app = f.restart();
    expect(app.messages.ports.sessionId).toBe(original);
    expect(app.config.values.profile.mcp_servers).toEqual([]);
    expect(app.sources.mcpServers.map(({ name }) => name)).toEqual(['chosen']);
    expect(readFileSync(f.profile, 'utf8')).toBe(starter);
    expect((await api.reload('chosen')).status).toBe(200);
    expect(
      (await api.request('mcp/enabled', 'PUT', { server: 'chosen', enabled: false })).status,
    ).toBe(200);
    expect((await api.reload('chosen')).status).toBe(404);
    await f.connect(app.url);
    const denied = await f.invoke('disabled', 'mcp_call', {
      name: 'chosen__long_reply',
      arguments: '{}',
    });
    expect(denied.status).not.toBe('succeeded');
    const completed = Promise.withResolvers<void>();
    cleanup.push(
      app.store.subscribe(() => {
        if (app.store.remoteMcp.read(original, callId)?.data.remoteTask?.state === 'completed')
          completed.resolve();
      }),
    );
    peer.set('completed');
    await completed.promise;
    const detail = await f.invoke('outcome', 'status', statusArgs(callId));
    expect(detail).toMatchObject({
      status: 'succeeded',
      result: { task: { state: 'completed', taskId } },
    });
    expect(JSON.stringify(detail.result)).toContain(answer);
    expect(peer.calls).toHaveLength(2);
    expect(excluded.counts.requests).toBe(0);
    expect(f.calls).toHaveLength(1);
  });

  test(`older ${adapter} profiles can add a missing reader and finish reading the original result`, async () => {
    const f = mcpVoiceFixture(adapter);
    let app = f.runtime;
    const api = mcpSettingsApi(() => app.url);
    const text = 'Käse • 世界\n'.repeat(5500) + 'End of result.';
    const peer = httpPeer({
      result: {
        structuredContent: { text },
        content: [],
      },
    });
    expect((await f.post(adapter)).status).toBe(200);
    const unlock = join(dirname(f.profile), 'unlock.toml');
    const previous =
      'config_version=1\n[profile.tools]\nenabled=["skills_list","mcp_discover","mcp_call"]\n';
    put(unlock, previous);
    app = f.restart();
    expect((await api.save('legacy', peer.url)).status).toBe(200);
    expect((await api.select('legacy')).status).toBe(200);
    expect((await api.list()).permissions).toMatchObject({
      discover: 'allowed',
      call: 'allowed',
      status: 'missing',
    });
    expect(readFileSync(unlock, 'utf8')).toBe(previous);
    expect((await api.reload('legacy')).status).toBe(200);
    const owner = app.messages.ports.sessionId;
    const first = await f.connect(app.url);
    const reply = await f.invoke('legacy', 'mcp_call', {
      name: 'legacy__echo',
      arguments: JSON.stringify({ text: 'Read the whole result.' }),
    });
    expect(reply.status).toBe('succeeded');
    const page = reply.result as unknown as McpResultPage;
    expect(page.nextOffset).toBeGreaterThan(0);
    const continuation = statusArgs(page.resultId, { offset: page.nextOffset });
    expect((await f.invoke('no-reader', 'status', continuation)).status).not.toBe('succeeded');
    expect(await (await api.grant({ status: true })).json()).toMatchObject({
      pending: true,
    });
    expect((await api.list()).permissions).toMatchObject({ status: 'pending' });
    await finishCall(first);
    expect(await (await api.request('capabilities/apply', 'POST', {})).json()).toMatchObject({
      pending: false,
    });
    expect((await api.list()).permissions).toMatchObject({ status: 'allowed' });
    expect(app.messages.ports.sessionId).toBe(owner);
    expect(app.config.values.profile.tools?.enabled).toEqual([
      'skills_list',
      'mcp_discover',
      'mcp_call',
      'status',
    ]);
    const link = await f.connect(app.url);
    expect(await longResult(f, reply.result)).toMatchObject({ structuredContent: { text } });
    expect(peer.counts.call).toBe(1);
    await finishCall(link);

    const other = await fetch(new URL('/v1/conversations', app.url), {
      method: 'POST',
      headers: { 'Idempotency-Key': 'another-test-conversation' },
    });
    expect(other.status).toBe(200);
    expect(app.messages.ports.sessionId).not.toBe(owner);
    const separate = await f.connect(app.url);
    expect((await f.invoke('wrong-owner', 'status', continuation)).status).not.toBe('succeeded');
    await finishCall(separate);
    expect(peer.counts.call).toBe(1);

    put(
      join(f.options.home, 'config.toml'),
      `config_version=1\ntrusted_folders=[${JSON.stringify(realpathSync(f.options.cwd))}]\n`,
    );
    put(join(f.options.cwd, '.ovh/config.toml'), previous);
    app = f.restart();
    expect((await api.list()).permissions).toMatchObject({
      call: 'allowed',
      status: 'missing',
      locked: true,
    });
    expect((await api.grant({ status: true })).status).toBe(409);
  });
}

for (const provider of ['gpt-live', 'gemini-live'] as const) {
  test(`empty home configures ${provider} over HTTP and restarts ready`, async () => {
    const peer = geminiPeer();
    const rtc = webRtcPeer();
    const f = fixture(home(), {
      liveSockets: peer.factory,
      liveHttp: peer.factory.http,
      webRtc: rtc.webRtc,
    });
    const startupPort = f.runtime.config.values.server.port;
    const startupOrigin = f.runtime.config.origins['server.port'];
    const blocked = await fetch(new URL('/v1/audio', f.runtime.url));
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toMatchObject({ code: 'setup_required' });
    expect(await (await fetch(f.route())).json()).toMatchObject({
      status: 'setup_required',
      providers: [{ id: 'gpt-live' }, { id: 'gemini-live' }],
    });
    expect(() => f.runtime.live).toThrow('Live setup required');
    const headers = provider === 'gemini-live' ? { Origin: f.route().origin } : undefined;
    const saved = await f.post(provider, headers);
    expect(saved.status).toBe(200);
    expect(saved.headers.get('cache-control')).toBe('no-store');
    expect(await saved.json()).toEqual({ status: 'ready', store: 'bun' });
    expect(f.runtime.config.values.server.port).toBe(Number(f.route().port));
    expect(f.runtime.config.values.server.port).toBe(startupPort);
    expect(f.runtime.config.origins['server.port']).toBe(startupOrigin);
    expect(f.calls).toEqual([
      provider === 'gpt-live'
        ? 'https://api.openai.com/v1/models'
        : 'https://generativelanguage.googleapis.com/v1beta/models',
    ]);
    expect([...f.keys.values()]).toEqual([key]);
    const profile = readFileSync(f.profile, 'utf8');
    expect(profile).toContain(`secret:${provider}.setup.`);
    expect(profile).not.toContain(key);
    expect(profile).not.toMatch(/^language\s*=/m);
    expect(profile).toContain('Reply in the language the user speaks');
    expect(lstatSync(f.profile).mode & 0o777).toBe(0o600);
    expect(
      f.runtime.tools
        .definitions()
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['skill_load', 'skills_list']);
    expect(f.runtime.sources.mcpServers).toEqual([]);
    if (provider === 'gemini-live') {
      await client(f.runtime.url, cleanup);
      expect(peer.frames[0]?.setup).toMatchObject({ model: 'gemini-live-1' });
      // Setup chooses no voice, and without a configured language Google decides.
      expect(peer.frames[0]?.setup).not.toHaveProperty('generation_config.speech_config');
      expect(JSON.stringify(peer.frames[0]?.setup?.tools)).toContain('"name":"skills_list"');
      expect(JSON.stringify(peer.frames[0]?.setup?.tools)).toContain('"name":"skill_load"');
      expect(JSON.stringify(peer.frames[0]?.setup)).toContain(
        'Reply in the language the user speaks',
      );
      expect(f.runtime.config.values.profile.live.adapters?.[provider]).toMatchObject({
        startSensitivity: 'low',
        endSensitivity: 'high',
        prefixPaddingMs: 100,
        silenceDurationMs: 300,
      });
    } else {
      await gptCall(f.runtime.url);
      expect(rtc.sessions).toHaveLength(1);
      expect(rtc.sessions[0]).toMatchObject({
        model: 'gpt-live-1.2',
        delegation: { type: 'responses', responses: { model: 'gpt-6-luna' } },
      });
      expect(JSON.stringify(rtc.sessions[0])).toContain('Reply in the language the user speaks');
      expect(JSON.stringify(rtc.sessions[0])).toContain('"name":"skills_list"');
      expect(JSON.stringify(rtc.sessions[0])).toContain('"name":"skill_load"');
      expect(JSON.stringify(rtc.sessions[0])).not.toContain(key);
    }
    expect(await (await fetch(f.route())).json()).toEqual({
      status: 'ready',
      preloadVoiceDetector: true,
    });
    expect(JSON.stringify(f.runtime.store.events(0))).not.toContain(key);
    const restarted = f.restart();
    expect(restarted.config.values.profile.live.adapter).toBe(provider);
    expect(await (await fetch(f.route())).json()).toEqual({
      status: 'ready',
      preloadVoiceDetector: true,
    });
    expect(f.calls).toHaveLength(1);
  });
}

async function localWebhookToken(base: string): Promise<string> {
  const url = new URL('/v1/settings/coding-agents', base);
  const response = await fetch(url, {
    method: 'POST',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'create', sender: 'report-monitor', submit: false }),
  });
  expect(response.status).toBe(200);
  const { settings, token } = (await response.json()) as CodingAgentTokenResult;
  expect(settings.tokens).toMatchObject([{ sender: 'report-monitor', submit: false }]);
  expect(token).toBeTruthy();
  return token!;
}

function initialToolNames(adapter: SetupInput['provider'], payload: unknown): string[] {
  type Declaration = { name?: string };
  const declared =
    adapter === 'gpt-live'
      ? (payload as { delegation: { responses: { tools: Declaration[] } } }).delegation.responses
          .tools
      : (payload as { tools: Declaration[] }).tools;
  return declared.flatMap(({ name }) => (name ? [name] : [])).sort();
}

for (const provider of ['gpt-live', 'gemini-live'] as const) {
  for (const tokenSetup of ['local settings', 'command line'] as const) {
    test(`fresh ${provider} advertises webhook recall according to the profile after ${tokenSetup} setup`, async () => {
      const f = mcpVoiceFixture(provider);
      expect((await f.post(provider, { Origin: f.route().origin })).status).toBe(200);
      const session = f.runtime.messages.ports.sessionId;
      const initial = await f.connect(f.runtime.url);
      const restricted = ['skill_load', 'skills_list'];
      expect(initialToolNames(provider, f.payloads()[0])).toEqual(restricted);
      await finishCall(initial);

      const settings = tokenSetup === 'local settings';
      const token = settings
        ? await localWebhookToken(f.runtime.url)
        : createToken(f.options, 'report-monitor');
      const text = 'Report ready.';
      const accepted = await fetch(new URL('/v1/webhooks/notify', f.runtime.url), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_id: 'report-1', text }),
      });
      expect(accepted.status).toBe(200);
      const receipt = (await accepted.json()) as WebhookNoticeReceipt;
      const runtime = f.restart();
      expect(runtime.store.record(receipt.message_id)?.sessionId).toBe(session);
      const returned = await f.connect(runtime.url);
      const startup = f.payloads().at(-1);
      const allowed = initialToolNames(provider, startup);
      expect(allowed).not.toContain('agent_submit');
      expect(JSON.stringify(startup)).not.toContain(text);
      expect(runtime.config.values.profile.agents ?? {}).toEqual({});

      const args = { view: 'notices', offset: null, id: null };
      if (settings) {
        for (const tool of ['conversation_updates', 'status', 'answer'])
          expect(allowed).toContain(tool);
        expect(await f.invoke('retrieve-notices', 'conversation_updates', args)).toMatchObject({
          status: 'succeeded',
          result: { items: [{ id: receipt.message_id, source: 'report-monitor', preview: text }] },
        });
      } else {
        expect(allowed).toEqual(restricted);
        const result = await runtime.tools.invoke('conversation_updates', args);
        expect(result.text).toContain('No tool with this name is available here');
      }
      await finishCall(returned);
    });
  }
}

test('tools and hosted search switched on in the settings reach the GPT-Live session', async () => {
  const rtc = webRtcPeer();
  const f = fixture(home(), { webRtc: rtc.webRtc });
  expect((await f.post('gpt-live')).status).toBe(200);
  const response = await fetch(new URL('/v1/settings/capabilities', f.runtime.url), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tools: { read: true, skills_list: false, skill_load: false },
      search: { mode: 'hosted' },
    }),
  });
  expect(await response.json()).toMatchObject({ pending: false, search: { mode: 'hosted' } });
  await gptCall(f.runtime.url);
  const session = JSON.stringify(rtc.sessions[0]);
  expect(session).toContain('"name":"read"');
  expect(session).not.toContain('"name":"skills_list"');
  expect(session).not.toContain('"name":"skill_load"');
  expect(session).toContain('"type":"web_search"');
  expect(session).not.toContain('"name":"bash"');
});

test('hosted search from adapter options is not reported as off', async () => {
  const f = fixture(home());
  expect((await f.post('gpt-live')).status).toBe(200);
  writeFileSync(
    f.profile,
    `${readFileSync(f.profile, 'utf8')}\n[profile.live.adapters.gpt-live.options.responses]\nhostedTools = [{ type = "web_search" }]\n`,
  );
  const route = new URL('/v1/settings/capabilities', f.runtime.url);
  expect(await (await fetch(route)).json()).toMatchObject({ search: { mode: 'custom' } });
  const off = await fetch(route, { method: 'PUT', body: '{"search":{"mode":"off"}}' });
  expect(await off.text()).toContain('adapter options');
});

test('invalid keys, permission errors, missing models and transport failures leave the home unconfigured', async () => {
  const logs = spyOn(console, 'error');
  cleanup.push(() => logs.mockRestore());
  const failures = [
    new LiveCatalogError(401),
    new LiveCatalogError(403),
    { data: [{ id: 'gpt-live-1' }] },
    new Error(key),
  ];
  const f = fixture(home(), {
    liveModelGet: () => {
      const result = failures.shift();
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
  });
  const cases = [
    [422, 'invalid_key'],
    [422, 'model_list_forbidden'],
    [422, 'live_model_unavailable'],
    [502, 'provider_unavailable'],
  ] as const;
  for (const [status, code] of cases) {
    const response = await f.post();
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(body).toContain(String(code));
    expect(body).not.toContain(key);
  }
  expect(existsSync(f.profile)).toBe(false);
  expect(f.keys.size).toBe(0);
  expect(JSON.stringify(f.runtime.store.events(0))).not.toContain(key);
  expect(JSON.stringify(report(f.options))).not.toContain(key);
  expect(JSON.stringify(logs.mock.calls)).not.toContain(key);
});

test('one setup request wins and a saved profile is preserved', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let modelCalls = 0;
  const f = fixture(home(), {
    async liveModelGet() {
      modelCalls++;
      entered.resolve();
      await release.promise;
      return { data: [{ id: 'gpt-live-1.2' }] };
    },
  });
  const first = f.post();
  await entered.promise;
  try {
    expect((await f.post('gemini-live')).status).toBe(409);
  } finally {
    release.resolve();
  }
  expect((await first).status).toBe(200);
  const content = readFileSync(f.profile, 'utf8');
  expect((await f.post('gemini-live')).status).toBe(409);
  expect(readFileSync(f.profile, 'utf8')).toBe(content);
  expect(f.keys.size).toBe(1);
  expect(modelCalls).toBe(1);
});

test('profile creation failure rolls back the new key and setup can retry with a different key', async () => {
  const f = fixture(home(), {
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.2' }] }),
  });
  const blocker = join(f.options.home, 'profiles');
  writeFileSync(blocker, 'fixture');
  const response = await f.post();
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ code: 'profile_save_failed' });
  expect(await (await fetch(f.route())).json()).toMatchObject({ status: 'setup_required' });
  expect(f.keys.size).toBe(0);
  unlinkSync(blocker);
  const replacement = 'fixture-setup-replacement';
  expect((await f.post('gpt-live', undefined, replacement)).status).toBe(200);
  expect([...f.keys.values()]).toEqual([replacement]);
});

test('Linux keychain unavailability selects a private file and exposes the storage warning', async () => {
  const unavailable = () => Promise.reject(new LinuxKeychainUnavailable());
  const f = fixture(home(), {
    secrets: { native: { get: unavailable, set: unavailable }, service: 'ovh-test-setup' },
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.2' }] }),
  });
  const response = await f.post();
  expect(response.status).toBe(200);
  const saved = (await response.json()) as import('@ovh/core/contracts').SetupResult;
  expect(saved).toMatchObject({ status: 'ready', store: 'file' });
  expect(saved.warning).toContain('private file');
  const profile = readFileSync(f.profile, 'utf8');
  const reference = /secret:([^"]+)/.exec(profile)![1]!;
  const directory = join(f.options.home, 'secrets');
  const file = join(directory, Buffer.from(reference).toString('hex') + '.secret');
  expect(profile).toContain('secret_store = "file"');
  expect(lstatSync(directory).mode & 0o777).toBe(0o700);
  expect(lstatSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, 'utf8')).toBe(key);
  f.restart();
  expect(await (await fetch(f.route())).json()).toEqual({
    status: 'ready',
    preloadVoiceDetector: true,
  });
});

test('local write rejects foreign origins, proxies, agent tokens and bodies before contacting the provider', async () => {
  const options = home();
  const token = createToken(options, 'setup-test');
  const f = fixture(options);
  const wrongOrigin = f.route().origin.replace('127.0.0.1', 'localhost');
  for (const headers of [
    { Origin: wrongOrigin },
    { Origin: 'https://foreign.example' },
    { Host: 'foreign.example' },
    { 'X-Forwarded-Prefix': '/' },
    { Authorization: `Bearer ${token}` },
  ]) {
    expect((await f.post('gpt-live', headers as Record<string, string>)).status).toBe(403);
  }
  expect((await fetch(f.route(), { headers: { Authorization: `Bearer ${token}` } })).status).toBe(
    403,
  );
  expect(
    (await fetch(f.route(), { method: 'POST', body: new URLSearchParams({ key }) })).status,
  ).toBe(415);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(' '.repeat(9000)));
      controller.close();
    },
  });
  expect(
    (
      await fetch(f.route(), {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/json' },
      })
    ).status,
  ).toBe(413);
  expect(f.calls).toEqual([]);
  expect(f.keys.size).toBe(0);
});

test('a saved profile activates on restart if the running process failed to start its Live runtime', async () => {
  let failed = false;
  const close = spyOn(new FakeLive(), 'close');
  const f = fixture(home(), {
    live: () => {
      if (!failed) {
        failed = true;
        const partial = new FakeLive();
        partial.close = close;
        partial.subscribe = () => {
          throw new Error('injected activation failure');
        };
        return partial;
      }
      return new FakeLive();
    },
  });
  const result = await f.post();
  expect(result.status).toBe(500);
  expect(await result.json()).toMatchObject({ code: 'profile_saved_restart_required' });
  expect(await (await fetch(f.route())).json()).toEqual({ status: 'setup_required' });
  expect(existsSync(f.profile)).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  f.restart();
  expect(await (await fetch(f.route())).json()).toEqual({
    status: 'ready',
    preloadVoiceDetector: true,
  });
});

test('missing configured credentials require setup and leave the existing profile untouched', async () => {
  const options = home();
  const path = join(options.home, 'config.toml');
  const content =
    'config_version=1\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\n[profile.live.adapters.gpt-live.secrets]\napi_key="env:OVH_TEST_SETUP_UNSET_KEY"\n';
  writeFileSync(path, content);
  const f = fixture(options);
  expect(await (await fetch(f.route())).json()).toEqual({ status: 'setup_required' });
  for (const [path, method] of [
    ['/v1/audio', 'GET'],
    ['/v1/conversations/conv_00000000000000000000000000/messages', 'POST'],
    ['/mcp', 'POST'],
  ] as const) {
    const response = await fetch(new URL(path, f.runtime.url), { method });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'setup_required',
      reason: 'credential_missing',
    });
  }
  expect((await f.post()).status).toBe(409);
  expect(readFileSync(path, 'utf8')).toBe(content);
  expect(f.calls).toEqual([]);
  expect(f.keys.size).toBe(0);
});

test('a named profile without an adapter is never replaced by first-run setup', async () => {
  const options = { ...home(), profile: 'named' };
  const path = join(options.home, 'profiles/named');
  mkdirSync(path, { recursive: true });
  const content = 'config_version=1\n[profile]\nprompt="Custom profile"\n';
  writeFileSync(join(path, 'profile.toml'), content);
  const f = fixture(options);
  expect(await (await fetch(f.route())).json()).toEqual({ status: 'setup_required' });
  expect((await f.post()).status).toBe(409);
  expect(readFileSync(join(path, 'profile.toml'), 'utf8')).toBe(content);
  expect(existsSync(f.profile)).toBe(false);
  expect(f.keys.size).toBe(0);
  expect(f.calls).toEqual([]);
});

test('unsupported adapters, malformed JSON and a failed key store never save a profile', async () => {
  const f = fixture(home(), {
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.2' }] }),
    secrets: {
      service: 'ovh-test-setup',
      native: {
        get: () => Promise.resolve(null),
        set: () => Promise.reject(new Error(key)),
      },
    },
  });
  const unsupported = await f.post('fake');
  expect(unsupported.status).toBe(400);
  expect(await unsupported.json()).toMatchObject({ code: 'unsupported_provider' });
  for (const body of [undefined, '{']) {
    const malformed = await fetch(f.route(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body } : {}),
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: 'invalid_input' });
  }
  const rejected = await f.post();
  expect(rejected.status).toBe(500);
  expect(await rejected.text()).not.toContain(key);
  expect(existsSync(f.profile)).toBe(false);
  expect(existsSync(join(f.options.home, 'secrets'))).toBe(false);
});

test('a stale saved adapter selection cannot redirect the setup profile', async () => {
  const options = home();
  const path = settingsPath(options.home, realpathSync(options.cwd), 'default');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '[live]\nadapter="fake"\n');
  const f = fixture(options);
  expect(await (await fetch(f.route())).json()).toMatchObject({ status: 'setup_required' });
  const result = await f.post();
  expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({ code: 'profile_conflict' });
  expect(f.calls).toEqual([]);
  expect(f.keys.size).toBe(0);
});

test('the setup status stays minimal if the configured key storage is unavailable', async () => {
  const options = home();
  const path = join(options.home, 'config.toml');
  writeFileSync(
    path,
    'config_version=1\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\n[profile.live.adapters.gpt-live.secrets]\napi_key="secret:fixture"\n',
  );
  const f = fixture(options, {
    secrets: {
      service: 'ovh-test-setup',
      native: {
        get: () => Promise.reject(new Error('synthetic unavailable store')),
        set: () => Promise.reject(new Error('unexpected write')),
      },
    },
  });
  expect(await (await fetch(f.route())).json()).toEqual({ status: 'setup_required' });
  const result = await fetch(new URL('/v1/audio', f.runtime.url));
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({
    code: 'setup_required',
    reason: 'credential_store_unavailable',
  });
  expect(f.calls).toEqual([]);
});

test('a key kept after rollback failed can be reused without overwriting it', async () => {
  let stored: string | null = null;
  let writes = 0;
  const f = fixture(home(), {
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.2' }] }),
    secrets: {
      service: 'ovh-test-setup',
      native: {
        get: () => Promise.resolve(stored),
        set: (_service, _name, value) => {
          stored = value;
          writes++;
          return Promise.resolve();
        },
        remove: () => Promise.reject(new Error('synthetic rollback failure')),
      },
    },
  });
  const blockingFile = join(f.options.home, 'profiles');
  writeFileSync(blockingFile, 'fixture');
  const failed = await f.post();
  expect(failed.status).toBe(500);
  expect(await failed.json()).toMatchObject({ code: 'key_saved_profile_failed' });
  expect(String(stored)).toBe(key);
  unlinkSync(blockingFile);
  const conflict = await f.post('gpt-live', undefined, 'fixture-nonmatching-key');
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: 'key_already_saved' });
  expect((await f.post()).status).toBe(200);
  expect(writes).toBe(1);
});

test('file fallback removes its key when profile creation fails', async () => {
  const unavailable = () => Promise.reject(new LinuxKeychainUnavailable());
  const f = fixture(home(), {
    secrets: { native: { get: unavailable, set: unavailable }, service: 'ovh-test-setup' },
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.2' }] }),
  });
  const blocker = join(f.options.home, 'profiles');
  writeFileSync(blocker, 'fixture');
  const response = await f.post();
  expect(await response.json()).toMatchObject({ code: 'profile_save_failed' });
  unlinkSync(blocker);
  expect((await f.post('gpt-live', undefined, 'fixture-different-key')).status).toBe(200);
});

test('only the local operator can discover and use the provider environment key', async () => {
  const variable = 'OPENAI_API_KEY';
  const previous = process.env[variable];
  delete process.env[variable];
  try {
    const f = fixture(home(), { live: () => new FakeLive() });
    const post = (body: object) =>
      fetch(f.route(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'gpt-live', ...body }),
      });
    const missing = await post({ useEnvironment: true });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ code: 'environment_key_missing' });
    process.env[variable] = key;
    const local = await (await fetch(f.route())).text();
    expect(JSON.parse(local)).toMatchObject({
      providers: [{ id: 'gpt-live', environmentVariable: variable }, { id: 'gemini-live' }],
    });
    expect(local).not.toContain(key);
    const forwarded = await fetch(f.route(), { headers: { 'X-Forwarded-For': '127.0.0.1' } });
    expect(forwarded.status).toBe(403);
    const forwardedBody = await forwarded.text();
    expect(forwardedBody).not.toContain(variable);
    expect(forwardedBody).not.toContain(key);
    expect((await post({ useEnvironment: true, key })).status).toBe(400);
    expect((await post({ useEnvironment: true, maxCostUsd: -1 })).status).toBe(400);

    const saved = await post({ useEnvironment: true, maxCostUsd: 2.5 });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ status: 'ready', store: 'env' });
    expect(f.calls).toEqual(['https://api.openai.com/v1/models']);
    expect(f.keys.size).toBe(0);
    const profile = readFileSync(f.profile, 'utf8');
    expect(profile).not.toContain(key);
    expect(profile).toContain(`api_key = "env:${variable}"`);
    expect(profile).toContain('maxCostUsd = 2.5');
    expect(f.restart().config.values.profile.live.adapters?.['gpt-live']?.maxCostUsd).toBe(2.5);
    expect(await (await fetch(f.route())).json()).toEqual({
      status: 'ready',
      preloadVoiceDetector: true,
    });
  } finally {
    if (previous === undefined) delete process.env[variable];
    else process.env[variable] = previous;
  }
});

for (const available of [true, false]) {
  test(`first setup explicitly saves ${available ? '1.2' : '1.1'} from the account catalog`, async () => {
    const f = fixture(home(), {
      liveModelGet: () =>
        Promise.resolve({
          data: [...(available ? [{ id: 'gpt-live-1.2' }] : []), { id: 'gpt-live-1.1' }],
        }),
    });
    const response = await f.post();
    expect(response.status).toBe(200);
    const result = (await response.json()) as { warning?: string };
    if (available) expect(result.warning).toBeUndefined();
    else
      expect(result.warning).toBe(
        'Your account does not list GPT-Live 1.2. Using GPT-Live 1.1; you can change this in Settings.',
      );
    const selected = available ? 'gpt-live-1.2' : 'gpt-live-1.1';
    expect(f.runtime.config.values.profile.live.adapters?.['gpt-live']?.model).toBe(selected);
    expect(readFileSync(f.profile, 'utf8')).toContain(selected);
    f.restart();
    expect(f.runtime.config.values.profile.live.adapters?.['gpt-live']?.model).toBe(selected);
    const saved = readFileSync(f.profile, 'utf8');
    expect((await f.post()).status).toBe(409);
    expect(readFileSync(f.profile, 'utf8')).toBe(saved);
  });
}

test('setup rejects an account listing neither supported default and saves no profile', async () => {
  const f = fixture(home(), { liveModelGet: () => Promise.resolve({ data: [] }) });
  expect((await f.post()).status).toBe(422);
  expect(existsSync(f.profile)).toBe(false);
  expect(f.keys.size).toBe(0);
});

const providers = {
  'gpt-live': { label: 'OpenAI API key', variable: 'OPENAI_API_KEY' },
  'gemini-live': { label: 'Gemini API key', variable: 'GEMINI_API_KEY' },
} as const;

for (const [first, next] of [
  ['gemini-live', 'gpt-live'],
  ['gpt-live', 'gemini-live'],
] as const) {
  test(`after a ${first} setup, settings switch to ${next} once its key is there`, async () => {
    const environment = new Map<string, string>();
    const f = fixture(home(), {
      secrets: {
        native: {
          get: () => Promise.resolve(key),
          set: () => Promise.resolve(),
          remove: () => Promise.resolve(),
        },
        service: 'ovh-test-setup',
        registry: new Map([
          [
            'env',
            {
              get: (name: string) => Promise.resolve(environment.get(name)),
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
    });
    expect((await f.post(first)).status).toBe(200);
    let runtime = f.runtime;
    const request = (adapter?: string) =>
      fetch(new URL('/v1/settings/live?catalog=false', runtime.url), {
        method: adapter ? 'PUT' : 'GET',
        headers: { Origin: new URL(runtime.url).origin },
        ...(adapter ? { body: JSON.stringify({ adapter }) } : {}),
      });
    const read = async () => (await (await request()).json()) as LiveSettings;
    const entry = (settings: LiveSettings, id: string) =>
      settings.adapters.find(({ descriptor }) => descriptor.id === id)!;
    const { label, variable } = providers[next];
    const missing =
      `Save the missing ${label} under API keys at the server’s local address, ` +
      `or set ${variable} on the server and restart.`;

    const without = await read();
    expect(entry(without, first)).toMatchObject({ selectable: true, issues: [] });
    expect(entry(without, next)).toMatchObject({ selectable: false, issues: [missing] });
    const refused = await request(next);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain(variable);
    expect((await read()).selected).toBe(first);

    environment.set(variable, 'fixture-second-provider-key');
    expect(entry(await read(), next)).toMatchObject({ selectable: true, issues: [] });
    const switched = await request(next);
    expect(switched.status).toBe(200);
    const body = await switched.text();
    expect(body).not.toContain('fixture-second-provider-key');
    expect((JSON.parse(body) as LiveSettings).selected).toBe(next);
    runtime = f.restart();
    const restarted = await read();
    expect(restarted.selected).toBe(next);
    if (next === 'gpt-live') {
      expect(entry(restarted, next).values['responsesModel']).toBe('gpt-6-luna');
      expect(restarted.modelRoles?.callControl).toEqual({
        source: 'live-reasoning',
        model: 'gpt-6-luna',
      });
    }
  });
}

test('a GPT-Live reasoning model set in the profile stays in effect', async () => {
  const options = home();
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6.1-terra"\n',
  );
  const f = fixture(options);
  const response = await fetch(new URL('/v1/settings/live?catalog=false', f.runtime.url));
  const settings = (await response.json()) as LiveSettings;
  expect(settings.modelRoles?.callControl).toEqual({
    source: 'live-reasoning',
    model: 'gpt-6.1-terra',
  });
});
