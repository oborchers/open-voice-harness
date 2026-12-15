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
  ExternalEnvelope,
  LiveAuthorization,
  LiveSocketFactory,
  SetupInput,
  WebRtcProvider,
  WebhookNoticeReceipt,
} from '@ovh/core/contracts';
import { LinuxKeychainUnavailable } from '../../packages/server/src/platform/secrets';
import { LiveCatalogError } from '../../packages/server/src/platform/provider';
import { client, geminiPeer as geminiToolPeer, provider as gptToolPeer } from './live-tool-helper';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { grantFixtureMessages } from '../fixtures/message-access';
import { outcome } from './mcp-helpers';

const cleanup: Array<() => void> = [];
const key = 'fixture-setup-key-sentinel';
afterEach(() => {
  cleanup.reverse().forEach((close) => close());
  cleanup.length = 0;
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
        return { data: [{ id: 'gpt-live-1.1' }] };
      }
      expect(auth).toMatchObject({ header: 'x-goog-api-key' });
      return {
        models: [
          { name: 'models/gemini-4-live', supportedGenerationMethods: ['bidiGenerateContent'] },
        ],
      };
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

function geminiPeer() {
  const payloads: { setup?: { model?: string; tools?: unknown } }[] = [];
  const sockets: LiveSocketFactory = {
    open(events) {
      queueMicrotask(() => events.open());
      return {
        send(data) {
          const payload = JSON.parse(data) as (typeof payloads)[number];
          payloads.push(payload);
          if (payload.setup) events.message(JSON.stringify({ setupComplete: {} }));
          return true;
        },
        close() {},
      };
    },
  };
  return { sockets, payloads };
}

function webRtcPeer(socket?: LiveSocketFactory) {
  const sessions: object[] = [];
  const webRtc: WebRtcProvider = {
    create(session) {
      sessions.push(session);
      return Promise.resolve({
        id: 'fixture-call',
        answer: 'fixture-sdp-answer',
        attach: (events) => {
          if (socket) return Promise.resolve(socket.open(events));
          queueMicrotask(() => events.open());
          return Promise.resolve({ send: () => true, close() {} });
        },
        close: () => Promise.resolve(),
      });
    },
  };
  return { webRtc, sessions };
}

function gptCall(base: string): Promise<WebSocket> {
  const socket = new WebSocket(new URL('/v1/audio', base.replace('http:', 'ws:')), 'ovh.audio.v1');
  cleanup.push(() => socket.close());
  return new Promise((resolve, reject) => {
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
      if (message.type === 'ready') resolve(socket);
    };
  });
}

for (const provider of ['gpt-live', 'gemini-live'] as const) {
  test(`empty home configures ${provider} over HTTP and restarts ready`, async () => {
    const peer = geminiPeer();
    const rtc = webRtcPeer();
    const f = fixture(home(), { liveSockets: peer.sockets, webRtc: rtc.webRtc });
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
      expect(peer.payloads[0]?.setup).toMatchObject({ model: 'models/gemini-4-live' });
      expect(JSON.stringify(peer.payloads[0]?.setup?.tools)).toContain('"name":"skills_list"');
      expect(JSON.stringify(peer.payloads[0]?.setup?.tools)).toContain('"name":"skill_load"');
      expect(JSON.stringify(peer.payloads[0]?.setup)).toContain(
        'Reply in the language the user speaks',
      );
      expect(f.runtime.config.values.profile.live.adapters?.[provider]).toMatchObject({
        voice: 'Kore',
        interruptionSource: 'provider',
        startSensitivity: 'low',
        endSensitivity: 'high',
        prefixPaddingMs: 100,
        silenceDurationMs: 300,
      });
    } else {
      await gptCall(f.runtime.url);
      expect(rtc.sessions).toHaveLength(1);
      expect(rtc.sessions[0]).toMatchObject({
        model: 'gpt-live-1.1',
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

for (const provider of ['gpt-live', 'gemini-live'] as const) {
  for (const tokenSetup of ['local settings', 'command line'] as const) {
    test(`fresh ${provider} advertises webhook recall according to the profile after ${tokenSetup} setup`, async () => {
      const gpt = gptToolPeer();
      const gemini = geminiToolPeer();
      const rtc = webRtcPeer(gpt.factory);
      const f = fixture(home(), { liveSockets: gemini.factory, webRtc: rtc.webRtc });
      expect((await f.post(provider, { Origin: f.route().origin })).status).toBe(200);
      const session = f.runtime.messages.ports.sessionId;
      const settings = tokenSetup === 'local settings';
      const token = settings
        ? await localWebhookToken(f.runtime.url)
        : createToken(f.options, 'report-monitor');
      grantFixtureMessages(f.options, token, session);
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
      const socket =
        provider === 'gpt-live'
          ? await gptCall(runtime.url)
          : (await client(runtime.url, cleanup)).ws;
      const startup = JSON.stringify(provider === 'gpt-live' ? rtc.sessions[0] : gemini.frames[0]);
      expect(startup.includes('"name":"conversation_updates"')).toBe(settings);
      expect(startup).not.toContain('"name":"agent_submit"');
      expect(startup).not.toContain(text);
      expect(runtime.config.values.profile.agents ?? {}).toEqual({});

      const args = { view: 'notices', offset: null, id: null };
      if (settings) {
        const id = 'retrieve-notices';
        const read = async () => {
          if (provider === 'gemini-live') {
            const result = gemini.result(id);
            gemini.call({ id, name: 'conversation_updates', args });
            return (await result).response.output;
          }
          const result = gpt.result(id);
          gpt.event({ type: 'response.created', response: { id: 'retrieve-result' } });
          gpt.call(id, 'conversation_updates', args);
          const wire = JSON.parse((await result).item.output) as { external: ExternalEnvelope };
          return outcome(wire.external);
        };
        expect(await read()).toMatchObject({
          status: 'succeeded',
          result: { items: [{ id: receipt.message_id, source: 'report-monitor', preview: text }] },
        });
      } else {
        const result = await runtime.tools.invoke('conversation_updates', args);
        expect(result.text).toContain('Tool is unavailable');
      }
      socket.close();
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
      return { data: [{ id: 'gpt-live-1.1' }] };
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
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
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
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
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
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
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
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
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
    liveModelGet: () => Promise.resolve({ data: [{ id: 'gpt-live-1.1' }] }),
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
