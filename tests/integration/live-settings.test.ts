import { answerOffers } from '../fixtures/voice-offer';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { invalidSavedSettings } from '../fixtures/browser-settings';
import { earconWav } from '../fixtures/earcons';
import { expect, spyOn, test } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  realpathSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { FakeLive } from '@ovh/live';
import type {
  AdapterSettingsValues,
  LiveConnect,
  LiveSettings,
  LiveVoiceList,
  LiveSettingsInput,
} from '@ovh/core/contracts';

const patch = (values: AdapterSettingsValues, id = 'gpt-live'): LiveSettingsInput => ({
  adapters: { [id]: { configVersion: 1, values } },
});
const state = (settings: LiveSettings, id = settings.selected) =>
  settings.adapters.find(({ descriptor }) => descriptor.id === id)!;

class ObservedLive extends FakeLive {
  readonly inputs: LiveConnect[] = [];
  override connect(input: LiveConnect): void {
    this.inputs.push(input);
    super.connect(input);
  }
}
function fixtureRuntime(auth = '', config?: string) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-live-settings-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    config ??
      `config_version=1
${auth}
[profile]
prompt="Local settings fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "fake"
[profile.dispatcher]
adapter = "openai"
model = "fake"
api_key = "env:OPENAI_API_KEY"
`,
  );
  if (config?.includes('earcons/custom.wav')) {
    mkdirSync(join(home, 'earcons'));
    writeFileSync(join(home, 'earcons/custom.wav'), earconWav());
  }
  const options = { cwd, home, port: 0 };
  const providers: ObservedLive[] = [];
  const ports = {
    live: () => {
      const live = new ObservedLive();
      providers.push(live);
      return live;
    },
  };
  let runtime = start(options, ports);
  return {
    cwd,
    home,
    providers,
    get runtime() {
      return runtime;
    },
    token: () => createToken(options, 'settings-test'),
    async request(value?: unknown, headers: HeadersInit = {}, path = '/v1/settings/live') {
      return fetch(new URL(path, runtime.url), {
        method: value === undefined ? 'GET' : 'PUT',
        headers: { Origin: new URL(runtime.url).origin, ...headers },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      });
    },
    sound(value?: unknown, headers: HeadersInit = {}) {
      return this.request(value, headers, '/v1/settings/earcons');
    },
    async read() {
      return (await (await this.request()).json()) as LiveSettings;
    },
    restart() {
      runtime.close();
      runtime = start(options, ports);
    },
    close() {
      runtime.close();
      rmSync(cwd, { force: true, recursive: true });
    },
  };
}
test('Live choices persist per folder and profile, including custom provider values', async () => {
  const f = fixtureRuntime();
  try {
    const initial = await f.read();
    const previous = state(initial);
    expect(initial.selected).toBe('gpt-live');
    expect(previous.values).toMatchObject({
      model: 'gpt-live-1.1',
      voice: 'nuri',
      interruptionSource: 'local',
      startSensitivity: 'high',
    });
    expect(previous.origins.voice).toBe('global');
    expect(previous.origins.model).toBe('global');
    expect(previous.descriptor.settings.find(({ key }) => key === 'voice')?.options).toContainEqual(
      { value: 'juni', label: 'Juni', language: 'de' },
    );
    expect((await f.request(patch({ model: 'custom-live', voice: 'voice_custom' }))).status).toBe(
      200,
    );
    f.restart();
    expect(state(await f.read()).overrides).toEqual({
      model: 'custom-live',
      voice: 'voice_custom',
    });
    for (const bad of [
      { adapter: 'invented' },
      patch({ transport: 'udp' }),
      patch({ voice: 1 }),
      { extra: true },
      { adapter: 'fake', ...patch({ transport: 'webrtc' }, 'fake') },
      patch({ api_key: 'env:FIXTURE' }, 'fake'),
      patch({ responsesModel: '   ' }),
      patch({ endpoint: 'fixture' }),
      { adapters: { fake: { configVersion: 99, values: {} } } },
      JSON.parse('{"adapters":{"constructor":{"configVersion":1,"values":{}}}}'),
    ]) {
      expect((await f.request(bad)).status).toBe(400);
    }
    expect(
      (await f.request(patch({ voice: 'juni' }), { Origin: 'https://foreign.example' })).status,
    ).toBe(403);
    expect((await f.request(patch({ voice: 'juni' }), { Forwarded: 'for=127.0.0.1' })).status).toBe(
      403,
    );
    const saved = state((await (await f.request(patch({ voice: 'juni' }))).json()) as LiveSettings);
    expect(saved.values.voice).toBe('juni');
    expect(saved.origins.voice).toBe('browser-settings');
    expect(saved.defaults.voice).toBe('nuri');
    expect(f.runtime.config.origins['profile.live.adapters.gpt-live.voice']).toBe(
      'browser-settings',
    );
    f.restart();
    expect(state(await f.read()).overrides).toEqual({ voice: 'juni' });
    expect(f.runtime.config.values.profile.live.adapters?.['gpt-live']?.voice).toBe('juni');
    expect((await f.request({ adapter: 'fake' })).status).toBe(200);
    expect((await f.read()).selected).toBe('fake');
    expect(state(await f.read(), 'gpt-live').overrides.voice).toBe('juni');
    expect((await f.request({ adapter: 'gpt-live' })).status).toBe(200);
    const reset = state((await (await f.request(patch({}))).json()) as LiveSettings);
    expect(reset.values).toEqual(previous.values);
    expect(reset.origins).toEqual(previous.origins);
    expect(reset.overrides).toEqual({});
  } finally {
    f.close();
  }
});
test('tokens cannot change browser settings and split listeners keep browser operations separate', async () => {
  const f = fixtureRuntime('[auth]\nmode="token"\n[server]\napi_scope="local"');
  try {
    const token = f.token();
    expect(
      (await f.request(patch({ voice: 'juni' }), { Authorization: `Bearer ${token}` })).status,
    ).toBe(401);
    expect((await f.request()).status).toBe(401);
    expect(
      (
        await fetch(new URL('/v1/settings/live', f.runtime.apiUrl), {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(404);
  } finally {
    f.close();
  }
});
test('voice and language update on the next call in the same conversation', async () => {
  const f = fixtureRuntime();
  const connect = async () => {
    const ws = new WebSocket(
      new URL('/v1/audio', f.runtime.url).href.replace('http:', 'ws:'),
      'ovh.audio.v1',
    );
    answerOffers(ws);
    const welcome = new Promise<{
      earconAssets: Record<string, string>;
      earcons: boolean;
      transport: string;
    }>((resolve, reject) => {
      ws.onopen = () =>
        ws.send(
          JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }),
        );
      ws.onmessage = (event) => {
        if (typeof event.data === 'string') {
          const data = JSON.parse(event.data) as {
            type: string;
            earconAssets: Record<string, string>;
            earcons: boolean;
            transport: string;
          };
          if (data.type === 'welcome') resolve(data);
        }
      };
      ws.onerror = reject;
    });
    return { ws, welcome: await welcome };
  };
  try {
    const first = await connect();
    const original = f.runtime.live;
    expect(await f.read()).toMatchObject({
      language: { overridden: false },
    });
    expect((await f.read()).language?.options).toContain('de');
    expect((await f.read()).language).not.toHaveProperty('value');
    expect((await f.request({ ...patch({ voice: 'flitz' }), language: 'de-DE' })).status).toBe(200);
    expect((await f.sound({ enabled: false, assets: { ended: 'off' } })).status).toBe(200);
    expect(first.welcome.earcons).toBe(true);
    expect(f.runtime.live).toBe(original);
    expect(f.providers.length).toBe(1);
    expect(f.providers[0]?.inputs.at(-1)?.voice).toBe('nuri');
    expect(f.providers[0]?.inputs.at(-1)?.instructions).not.toContain('Speak in the language');
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await new Promise<void>((resolve) => {
      first.ws.onclose = () => resolve();
    });
    const second = await connect();
    expect(f.providers.length).toBe(2);
    expect(f.providers[1]?.inputs.at(-1)?.voice).toBe('flitz');
    expect(f.providers[1]?.inputs.at(-1)?.instructions).toContain('Speak in the language "de-DE".');
    expect(f.runtime.live).not.toBe(original);
    expect(second.welcome.transport).toBe('webrtc');
    expect(second.welcome.earcons).toBe(false);
    expect(second.welcome.earconAssets['ended']).toBe('');
    second.ws.close();
    f.restart();
    expect((await f.read()).language).toMatchObject({ value: 'de-DE', overridden: true });
    expect((await f.request({ adapter: 'gemini-live' })).status).toBe(200);
    expect((await f.read()).language).toMatchObject({
      value: 'de-DE',
    });
    expect((await f.read()).language?.options).toContain('zh-Hant');
    expect((await f.request({ language: null })).status).toBe(200);
    const reset = (await f.read()).language;
    expect(reset?.overridden).toBe(false);
    expect(reset).not.toHaveProperty('value');
  } finally {
    f.close();
  }
});

test('the voices route lists by language and names the voice of the configured one', async () => {
  const voices = async (f: ReturnType<typeof fixtureRuntime>, query: string) => {
    const response = await f.request(undefined, {}, `/v1/settings/voices?${query}`);
    return { status: response.status, list: (await response.json()) as LiveVoiceList };
  };
  const unconfigured = fixtureRuntime();
  try {
    const open = await voices(unconfigured, 'adapter=gpt-live');
    expect(open.status).toBe(200);
    expect(open.list).toMatchObject({ adapter: 'gpt-live', language: 'en', catalog: 'ready' });
    expect(open.list).not.toHaveProperty('defaultVoice');
    const german = await voices(unconfigured, 'adapter=gpt-live&language=de');
    expect(german.list.defaultVoice).toBe('juni');
    expect((await voices(unconfigured, 'adapter=unknown')).status).toBe(400);
    expect((await voices(unconfigured, '')).status).toBe(400);
  } finally {
    unconfigured.close();
  }
  const configured = fixtureRuntime(
    '',
    `config_version=1
[profile]
language="de-DE"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="fake"
`,
  );
  try {
    const own = await voices(configured, 'adapter=gpt-live');
    expect(own.list).toMatchObject({ language: 'de-DE', defaultVoice: 'juni' });
  } finally {
    configured.close();
  }
});

test('settings support an explicitly selected offline test profile', async () => {
  const f = fixtureRuntime('', 'config_version=1\n[profile.live]\nadapter="fake"\n');
  try {
    const initial = await f.read();
    expect(initial.selected).toBe('fake');
    expect(initial.selectedOrigin).toBe('global');
    expect(state(initial).values).toEqual({
      betweenCallMessagesSpoken: true,
    });
    expect(state(initial, 'gpt-live').selectable).toBe(false);
    expect((await f.request(patch({ transport: 'websocket' }, 'fake'))).status).toBe(400);
    expect((await f.request(patch({ betweenCallMessagesSpoken: false }, 'fake'))).status).toBe(200);
    expect(state(await f.read()).origins.betweenCallMessagesSpoken).toBe('browser-settings');
    expect((await f.request({ adapter: 'gpt-live' })).status).toBe(400);
    expect((await f.request(patch({}, 'fake'))).status).toBe(200);
    expect(state(await f.read()).values).toEqual(state(initial).values);
  } finally {
    f.close();
  }
});

test('sound overrides preserve Live choices, preview custom profile WAVs, survive restart and reset independently', async () => {
  const f = fixtureRuntime(
    '',
    'config_version=1\n[profile.earcon_assets]\nready="earcons/custom.wav"\nended=""\n',
  );
  const read = async () =>
    (await (await f.sound()).json()) as import('@ovh/core/contracts').EarconSettings;
  try {
    const initial = await read();
    expect(initial.values.enabled).toBe(true);
    expect(initial.values.assets?.['ready']).toBe('profile');
    expect(JSON.stringify(initial)).not.toContain('earcons/custom.wav');
    expect(JSON.stringify(initial)).not.toContain(f.home);
    expect(initial.values.assets?.['ended']).toBe('off');
    const preview = initial.previews['ready']!;
    expect(preview).toMatch(/^\/earcons\/custom\/[a-f0-9]{64}\.wav$/);
    expect(
      new Uint8Array(await (await fetch(new URL(preview, f.runtime.url))).arrayBuffer()),
    ).toEqual(earconWav());
    writeFileSync(
      join(f.home, 'config.toml'),
      `config_version=1
[profile]
prompt="Local settings fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="fake"
[profile.earcon_assets]
ready=${JSON.stringify(join(f.home, 'earcons', 'custom.wav'))}
ended=""
`,
    );
    f.restart();
    expect(JSON.stringify(await read())).not.toContain(f.home);
    for (const bad of [
      { enabled: 'false' },
      { assets: { unknown: '' } },
      { assets: { ready: 'https://foreign.example/audio.wav' } },
      { assets: { ready: '../../other.wav' } },
      { extra: true },
    ])
      expect((await f.sound(bad)).status).toBe(400);
    expect((await f.sound({ enabled: false }, { Origin: 'https://foreign.example' })).status).toBe(
      403,
    );
    expect((await f.sound({ enabled: false }, { Forwarded: 'for=127.0.0.1' })).status).toBe(403);
    expect((await f.sound({ enabled: false }, { Origin: '' })).status).toBe(403);
    expect((await f.sound({ enabled: false, assets: { ready: 'off' } })).status).toBe(200);
    expect((await f.request(patch({ voice: 'juni' }))).status).toBe(200);
    f.restart();
    const saved = await read();
    expect(saved.values.enabled).toBe(false);
    expect(saved.previews['ready']).toBe('');
    expect(saved.origins['enabled']).toBe('browser-settings');
    expect(f.runtime.config.origins['profile.earcon_assets.ready']).toBe('browser-settings');
    expect(state(await f.read()).values.voice).toBe('juni');
    await f.request(patch({}));
    expect((await read()).values.enabled).toBe(false);
    await f.sound({});
    expect((await read()).values).toEqual(initial.values);
    await f.sound({
      enabled: true,
      assets: Object.fromEntries(
        Object.keys(initial.stockPreviews).map((name) => [name, 'stock'] as const),
      ),
    });
    const reset = await read();
    expect(Object.values(reset.values.assets ?? {}).every((choice) => choice === 'stock')).toBe(
      true,
    );
    expect(reset.previews['ready']).toBe('/earcons/ready.wav');
    expect(reset.profilePreviews['ready']).toBe(preview);
    expect((await fetch(new URL('/earcons/ended.wav', f.runtime.url))).status).toBe(200);
  } finally {
    f.close();
  }
});

test('dialing can be disabled, restored and reset through browser settings across restart', async () => {
  const f = fixtureRuntime();
  const read = async () =>
    (await (await f.sound()).json()) as import('@ovh/core/contracts').EarconSettings;
  try {
    const initial = await read();
    expect(initial.values.assets?.['dialing']).toBe('stock');
    expect((await f.sound({ assets: { dialing: 'off' } })).status).toBe(200);
    expect((await read()).previews['dialing']).toBe('');
    f.restart();
    const disabled = await read();
    expect(disabled.values.assets).toEqual({ ...initial.values.assets, dialing: 'off' });
    expect(disabled.overrides.assets?.['dialing']).toBe('off');
    expect((await f.sound({ assets: { dialing: 'stock' } })).status).toBe(200);
    expect((await read()).previews['dialing']).toBe('/earcons/dialing.wav');
    expect((await f.sound({ enabled: false, assets: { dialing: 'off' } })).status).toBe(200);
    expect((await read()).values.enabled).toBe(false);
    expect((await f.sound({})).status).toBe(200);
    const reset = await read();
    expect(reset.values).toEqual(initial.values);
    expect(reset.overrides).toEqual({});
    f.restart();
    expect((await read()).values).toEqual(initial.values);
  } finally {
    f.close();
  }
});

test('sound writes require the browser operator and remain isolated from the API listener', async () => {
  const f = fixtureRuntime('[auth]\nmode="token"\n[server]\napi_scope="local"');
  try {
    const headers = { Authorization: `Bearer ${f.token()}` };
    expect((await f.sound({ enabled: false }, headers)).status).toBe(401);
    expect((await f.sound()).status).toBe(401);
    expect(
      (await fetch(new URL('/v1/settings/earcons', f.runtime.apiUrl), { headers })).status,
    ).toBe(404);
  } finally {
    f.close();
  }
});

test('saved choices do not cross working folders or selected profiles', async () => {
  const f = fixtureRuntime();
  let other: ReturnType<typeof start> | undefined;
  try {
    await f.request(patch({ voice: 'juni' }));
    f.runtime.close();
    const cwd = join(f.cwd, 'other');
    mkdirSync(cwd);
    other = start({ cwd, home: f.home, port: 0 }, { live: () => new FakeLive() });
    let settings = (await (
      await fetch(new URL('/v1/settings/live', other.url))
    ).json()) as LiveSettings;
    expect(state(settings).overrides).toEqual({});
    expect(state(settings).values.voice).toBe('nuri');
    other.close();
    mkdirSync(join(f.home, 'profiles', 'second'), { recursive: true });
    writeFileSync(
      join(f.home, 'profiles', 'second', 'profile.toml'),
      'config_version=1\n[profile]\n[profile.live.adapters.gpt-live]\nvoice = "flitz"\n',
    );
    other = start(
      { cwd: f.cwd, home: f.home, profile: 'second', port: 0 },
      { live: () => new FakeLive() },
    );
    settings = (await (
      await fetch(new URL('/v1/settings/live', other.url))
    ).json()) as LiveSettings;
    expect(state(settings).overrides).toEqual({});
    expect(state(settings).values.voice).toBe('flitz');
    other.close();
    f.restart();
    expect(state(await f.read()).values.voice).toBe('juni');
  } finally {
    other?.close();
    f.close();
  }
});

for (const fixture of invalidSavedSettings) {
  test(`${fixture.title} falls back with a warning and preserves the other valid settings group`, async () => {
    const f = fixtureRuntime();
    const warning = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await f.request(patch({ voice: 'juni' }));
      const directory = join(f.home, 'state', 'settings');
      const file = readdirSync(directory).find((name) => name.endsWith('.toml'))!;
      writeFileSync(join(directory, file), fixture.value);
      f.restart();
      expect(state(await f.read()).overrides).toEqual(fixture.live ? { voice: 'juni' } : {});
      const sound = (await (
        await f.sound()
      ).json()) as import('@ovh/core/contracts').EarconSettings;
      expect(sound.overrides).toEqual(fixture.sound ? { enabled: false } : {});
      expect(sound.values.enabled).toBe(!fixture.sound);
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(fixture.warning));
    } finally {
      warning.mockRestore();
      f.close();
    }
  });
}

test('removing the dispatcher invalidates saved client delegation without discarding sound settings', async () => {
  const f = fixtureRuntime();
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const configPath = join(f.home, 'config.toml');
    const clientConfig = readFileSync(configPath, 'utf8').replace(
      'responsesModel = "fake"',
      'delegation = "client"',
    );
    writeFileSync(configPath, clientConfig);
    f.restart();
    expect((await f.request(patch({ voice: 'juni' }))).status).toBe(200);
    expect((await f.request({ adapter: 'gpt-live' })).status).toBe(200);
    await f.sound({ enabled: false });
    writeFileSync(join(f.home, 'config.toml'), 'config_version=1\n');
    f.restart();
    expect((await f.read()).selected).toBe('fake');
    expect(state(await f.read(), 'gpt-live').overrides).toEqual({});
    expect(
      ((await (await f.sound()).json()) as import('@ovh/core/contracts').EarconSettings).values
        .enabled,
    ).toBe(false);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('saved Live settings'));
  } finally {
    warning.mockRestore();
    f.close();
  }
});

test('reset never validates profile defaults against the adapter catalog and partial changes validate only changed fields', async () => {
  const f = fixtureRuntime(
    '',
    `config_version=1
[profile]
prompt="Profile outside the current adapter catalog"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "future-profile-model"
voice = "future-profile-voice"
responsesModel = "fake"
[profile.dispatcher]
adapter = "openai"
model = "fake"
api_key = "env:OPENAI_API_KEY"
`,
  );
  try {
    expect((await f.request(patch({ voice: 'juni' }))).status).toBe(200);
    expect(state(await f.read()).values.model).toBe('future-profile-model');
    expect((await f.request(patch({ model: 'gpt-live-1.1' }))).status).toBe(200);
    expect(state(await f.read()).values.voice).toBe('future-profile-voice');
    expect((await f.request(patch({}))).status).toBe(200);
    expect(state(await f.read()).values.model).toBe('future-profile-model');
    expect(state(await f.read()).values.voice).toBe('future-profile-voice');
    expect(state(await f.read()).origins.model).toBe('global');
    f.restart();
    expect(state(await f.read()).overrides).toEqual({});
  } finally {
    f.close();
  }
});

test('an unreadable settings location warns and starts with profile defaults', async () => {
  const f = fixtureRuntime();
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    mkdirSync(settingsPath(f.home, f.cwd, 'default'), { recursive: true });
    f.restart();
    expect(state(await f.read()).overrides).toEqual({});
    expect(
      ((await (await f.sound()).json()) as import('@ovh/core/contracts').EarconSettings).overrides,
    ).toEqual({});
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('file could not be read or parsed'),
    );
  } finally {
    warning.mockRestore();
    f.close();
  }
});

test('adapter capabilities constrain detection overrides and persist Gemini detection settings for the next call', async () => {
  const config = `config_version=1
[profile]
prompt="Sprich Deutsch."
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model = "gemini-live-1"
voice = "Kore"
`;
  const f = fixtureRuntime('', config);
  try {
    const initial = await f.read();
    for (const key of [
      'startSensitivity',
      'endSensitivity',
      'prefixPaddingMs',
      'silenceDurationMs',
    ])
      expect(state(initial).values).not.toHaveProperty(key);
    const keys = state(initial).descriptor.settings.map(({ key }) => key);
    expect(keys).not.toContain('interruptionSource');
    expect(keys).not.toContain('transport');
    for (const removed of [{ interruptionSource: 'local' }, { transport: 'websocket' }])
      expect((await f.request(patch(removed, 'gemini-live'))).status).toBe(400);
    const response = await f.request(
      patch(
        {
          startSensitivity: 'high',
          endSensitivity: 'low',
          prefixPaddingMs: 200,
          silenceDurationMs: 500,
        },
        'gemini-live',
      ),
    );
    expect(response.status).toBe(200);
    expect(f.runtime.config.values.profile.live.adapters?.['gemini-live']).toMatchObject({
      startSensitivity: 'high',
      endSensitivity: 'low',
      prefixPaddingMs: 200,
      silenceDurationMs: 500,
    });
    expect(state(await f.read()).origins.startSensitivity).toBe('browser-settings');
    f.restart();
    expect(state(await f.read()).values.startSensitivity).toBe('high');
    const reset = (await (await f.request(patch({}, 'gemini-live'))).json()) as LiveSettings;
    expect(state(reset).values).not.toHaveProperty('startSensitivity');
    expect((await f.request(patch({ prefixPaddingMs: -1 }, 'gemini-live'))).status).toBe(400);
    expect((await f.request(patch({ silenceDurationMs: 2001 }, 'gemini-live'))).status).toBe(400);
    expect(
      (
        await f.request(
          patch(
            { adapter: 'fake', transport: 'websocket', interruptionSource: 'local' },
            'gemini-live',
          ),
        )
      ).status,
    ).toBe(400);
  } finally {
    f.close();
  }
  const gpt = fixtureRuntime();
  try {
    expect(state(await gpt.read()).values.interruptionSource).toBe('local');
    expect((await gpt.request(patch({ interruptionSource: 'provider' }))).status).toBe(400);
    expect((await gpt.request(patch({ silenceDurationMs: 100 }))).status).toBe(400);
    expect((await gpt.request(patch({ startSensitivity: 'low' }))).status).toBe(200);
  } finally {
    gpt.close();
  }
});
