import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { invalidSavedSettings } from '../fixtures/browser-settings';
import { earconWav } from '../fixtures/earcons';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, createToken } from '@ovh/server';
import { FakeLive } from '@ovh/live';
import type { LiveConnect, LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';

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
model="gpt-live-1.1"
voice="nuri"
dispatcher_model="fake"
prompt="Local settings fixture"
[profile.live]
adapter="gpt-live"
transport="websocket"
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
test('Live choices persist per folder and profile, report origins, reset and reject unsupported values', async () => {
  const f = fixtureRuntime();
  try {
    const initial = await f.read();
    expect(initial.values).toEqual({
      adapter: 'gpt-live',
      model: 'gpt-live-1.1',
      voice: 'nuri',
      transport: 'websocket',
      interruptionSource: 'local',
      startSensitivity: 'high',
    });
    expect(initial.origins.voice).toBe('global');
    expect(initial.catalog[0]?.voices).toContain('juni');
    expect((await f.request({ model: 'gpt-live-1.1' })).status).toBe(200);
    for (const bad of [
      { voice: 'invented' },
      { model: 'invented' },
      { adapter: 'invented' },
      { transport: 'udp' },
      { voice: 1 },
      { extra: true },
      { adapter: 'fake', transport: 'webrtc' },
    ]) {
      expect((await f.request(bad)).status).toBe(400);
    }
    expect((await f.request({ voice: 'juni' }, { Origin: 'https://foreign.example' })).status).toBe(
      403,
    );
    expect((await f.request({ voice: 'juni' }, { Forwarded: 'for=127.0.0.1' })).status).toBe(403);
    const saved = (await (
      await f.request({ voice: 'juni', transport: 'webrtc' })
    ).json()) as LiveSettings;
    expect(saved.values.voice).toBe('juni');
    expect(saved.origins.voice).toBe('browser-settings');
    expect(saved.defaults.voice).toBe('nuri');
    expect(f.runtime.config.origins['profile.voice']).toBe('browser-settings');
    expect(f.runtime.config.values.profile.live?.transport).toBe('webrtc');
    f.restart();
    expect((await f.read()).overrides).toEqual({ voice: 'juni', transport: 'webrtc' });
    expect(f.runtime.config.values.profile.voice).toBe('juni');
    const reset = (await (await f.request({})).json()) as LiveSettings;
    expect(reset.values).toEqual(initial.values);
    expect(reset.origins).toEqual(initial.origins);
    expect(reset.overrides).toEqual({});
    expect((await f.request({ adapter: 'fake', transport: 'websocket' })).status).toBe(200);
  } finally {
    f.close();
  }
});
test('tokens cannot change browser settings and split listeners keep browser operations separate', async () => {
  const f = fixtureRuntime('[auth]\nmode="token"\n[server]\napi_scope="local"');
  try {
    const token = f.token();
    expect((await f.request({ voice: 'juni' }, { Authorization: `Bearer ${token}` })).status).toBe(
      403,
    );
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
test('a Live setting updates the provider only on the next call, including resume of the same conversation', async () => {
  const f = fixtureRuntime();
  const connect = async () => {
    const ws = new WebSocket(
      new URL('/v1/audio', f.runtime.url).href.replace('http:', 'ws:'),
      'ovh.audio.v1',
    );
    const welcome = new Promise<{
      earconAssets: Record<string, string>;
      earcons: boolean;
      transport: string;
    }>((resolve, reject) => {
      ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', version: 1, newStart: true }));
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
    expect((await f.request({ voice: 'flitz' } satisfies LiveSettingsInput)).status).toBe(200);
    expect((await f.sound({ enabled: false, assets: { ended: 'off' } })).status).toBe(200);
    expect(first.welcome.earcons).toBe(true);
    expect(f.runtime.live).toBe(original);
    expect(f.providers.length).toBe(1);
    expect(f.providers[0]?.inputs.at(-1)?.voice).toBe('nuri');
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await new Promise<void>((resolve) => {
      first.ws.onclose = () => resolve();
    });
    const second = await connect();
    expect(f.providers.length).toBe(2);
    expect(f.providers[1]?.inputs.at(-1)?.voice).toBe('flitz');
    expect(f.runtime.live).not.toBe(original);
    expect(second.welcome.transport).toBe('websocket');
    expect(second.welcome.earcons).toBe(false);
    expect(second.welcome.earconAssets['ended']).toBe('');
    second.ws.close();
  } finally {
    f.close();
  }
});

test('settings support fresh offline profiles without a Live section', async () => {
  const f = fixtureRuntime('', 'config_version=1\n');
  try {
    const initial = await f.read();
    expect(initial.values).toEqual({ adapter: 'fake', transport: 'websocket' });
    expect((await f.request({ transport: 'websocket' })).status).toBe(200);
    expect((await f.read()).origins.transport).toBe('browser-settings');
    expect(
      (
        await f.request({
          adapter: 'gpt-live',
          model: 'gpt-live-1.1',
          voice: 'juni',
          transport: 'websocket',
        })
      ).status,
    ).toBe(400);
    expect((await f.request({ adapter: 'fake', transport: 'websocket' })).status).toBe(200);
    expect((await f.read()).origins.adapter).toBe('browser-settings');
    expect((await f.request({})).status).toBe(200);
    expect((await f.read()).values).toEqual(initial.values);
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
    expect((await f.request({ voice: 'juni' })).status).toBe(200);
    f.restart();
    const saved = await read();
    expect(saved.values.enabled).toBe(false);
    expect(saved.previews['ready']).toBe('');
    expect(saved.origins['enabled']).toBe('browser-settings');
    expect(f.runtime.config.origins['profile.earcon_assets.ready']).toBe('browser-settings');
    expect((await f.read()).values.voice).toBe('juni');
    await f.request({});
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

test('sound writes require the browser operator and remain isolated from the API listener', async () => {
  const f = fixtureRuntime('[auth]\nmode="token"\n[server]\napi_scope="local"');
  try {
    const headers = { Authorization: `Bearer ${f.token()}` };
    expect((await f.sound({ enabled: false }, headers)).status).toBe(403);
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
    await f.request({ voice: 'juni' });
    f.runtime.close();
    const cwd = join(f.cwd, 'other');
    mkdirSync(cwd);
    other = start({ cwd, home: f.home, port: 0 }, { live: () => new FakeLive() });
    let settings = (await (
      await fetch(new URL('/v1/settings/live', other.url))
    ).json()) as LiveSettings;
    expect(settings.overrides).toEqual({});
    expect(settings.values.voice).toBe('nuri');
    other.close();
    mkdirSync(join(f.home, 'profiles', 'second'), { recursive: true });
    writeFileSync(
      join(f.home, 'profiles', 'second', 'profile.toml'),
      'config_version=1\n[profile]\nvoice="flitz"\n',
    );
    other = start(
      { cwd: f.cwd, home: f.home, profile: 'second', port: 0 },
      { live: () => new FakeLive() },
    );
    settings = (await (
      await fetch(new URL('/v1/settings/live', other.url))
    ).json()) as LiveSettings;
    expect(settings.overrides).toEqual({});
    expect(settings.values.voice).toBe('flitz');
    other.close();
    f.restart();
    expect((await f.read()).values.voice).toBe('juni');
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
      await f.request({ voice: 'juni' });
      const directory = join(f.home, 'state', 'settings');
      const file = readdirSync(directory).find((name) => name.endsWith('.toml'))!;
      writeFileSync(join(directory, file), fixture.value);
      f.restart();
      expect((await f.read()).overrides).toEqual(fixture.live ? { voice: 'juni' } : {});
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

test('a profile change invalidates a saved provider switch without discarding sound settings', async () => {
  const f = fixtureRuntime();
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await f.request({
      adapter: 'gpt-live',
      model: 'gpt-live-1.1',
      voice: 'juni',
      transport: 'websocket',
    });
    await f.sound({ enabled: false });
    writeFileSync(join(f.home, 'config.toml'), 'config_version=1\n');
    f.restart();
    expect((await f.read()).values.adapter).toBe('fake');
    expect((await f.read()).overrides).toEqual({});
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
model="future-profile-model"
voice="future-profile-voice"
dispatcher_model="fake"
prompt="Profile outside the current adapter catalog"
[profile.live]
adapter="gpt-live"
transport="websocket"
`,
  );
  try {
    expect((await f.request({ voice: 'juni' })).status).toBe(200);
    expect((await f.read()).values.model).toBe('future-profile-model');
    expect((await f.request({ model: 'gpt-live-1.1' })).status).toBe(200);
    expect((await f.read()).values.voice).toBe('future-profile-voice');
    expect((await f.request({})).status).toBe(200);
    expect((await f.read()).values.model).toBe('future-profile-model');
    expect((await f.read()).values.voice).toBe('future-profile-voice');
    expect((await f.read()).origins.model).toBe('global');
    f.restart();
    expect((await f.read()).overrides).toEqual({});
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
    expect((await f.read()).overrides).toEqual({});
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

test('adapter capabilities constrain detection overrides and persist local Gemini choice for the next call', async () => {
  const config = `config_version=1
[profile]
model="gemini-4-live"
voice="Kore"
prompt="Sprich Deutsch."
[profile.live]
adapter="gemini-live"
transport="websocket"
`;
  const f = fixtureRuntime('', config);
  try {
    const initial = await f.read();
    expect(initial.values.interruptionSource).toBe('provider');
    expect(initial.values.startSensitivity).toBe('low');
    expect(initial.catalog[0]?.interruptionSources).toEqual(['provider', 'local']);
    const response = await f.request({
      interruptionSource: 'local',
      startSensitivity: 'high',
      endSensitivity: 'low',
      prefixPaddingMs: 200,
      silenceDurationMs: 500,
    });
    expect(response.status).toBe(200);
    expect(f.runtime.config.values.profile.live).toMatchObject({
      interruptionSource: 'local',
      startSensitivity: 'high',
      endSensitivity: 'low',
      prefixPaddingMs: 200,
      silenceDurationMs: 500,
    });
    expect((await f.read()).origins.interruptionSource).toBe('browser-settings');
    f.restart();
    expect((await f.read()).values.interruptionSource).toBe('local');
    const reset = (await (await f.request({})).json()) as LiveSettings;
    expect(reset.values.interruptionSource).toBe('provider');
    expect((await f.request({ prefixPaddingMs: -1 })).status).toBe(400);
    expect((await f.request({ silenceDurationMs: 2001 })).status).toBe(400);
    expect(
      (await f.request({ adapter: 'fake', transport: 'websocket', interruptionSource: 'local' }))
        .status,
    ).toBe(400);
  } finally {
    f.close();
  }
  const gpt = fixtureRuntime();
  try {
    expect((await gpt.read()).catalog[0]?.interruptionSources).toEqual(['local']);
    expect((await gpt.request({ interruptionSource: 'provider' })).status).toBe(400);
    expect((await gpt.request({ silenceDurationMs: 100 })).status).toBe(400);
    expect((await gpt.request({ startSensitivity: 'low' })).status).toBe(200);
  } finally {
    gpt.close();
  }
});
