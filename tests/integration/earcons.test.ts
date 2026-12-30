import { answerOffers } from '../fixtures/voice-offer';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { AudioWelcome, PublicConfig, EarconSettings } from '@ovh/core/contracts';
import { earconWav } from '../fixtures/earcons';

test('configured local audio reaches the welcome frame and shares the asset Origin boundary', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-earcon-loopback-'));
  const home = join(cwd, 'home');
  mkdirSync(join(home, 'earcons'), { recursive: true });
  const bytes = earconWav();
  writeFileSync(join(home, 'earcons', 'custom.wav'), bytes);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.earcon_assets]
ready="earcons/custom.wav"
ended=""
`,
  );
  const options = { cwd, home, port: 0 };
  const token = createToken(options, 'earcon-fixture');
  const headers = { Authorization: `Bearer ${token}` };
  const runtime = start(options);
  const Socket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const socket = new Socket(new URL('/v1/audio', runtime.url.replace(/^http/, 'ws')).toString(), {
    protocols: ['ovh.audio.v1'],
  });
  answerOffers(socket);
  try {
    const welcome = await new Promise<AudioWelcome>((resolve, reject) => {
      socket.onerror = () => reject(new Error('Audio socket failed'));
      socket.onopen = () =>
        socket.send(
          JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }),
        );
      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        const value = JSON.parse(event.data) as AudioWelcome;
        if (value.type === 'welcome') resolve(value);
      };
    });
    const path = welcome.earconAssets?.['ready'];
    expect(path).toMatch(/^\/earcons\/custom\/[a-f0-9]{64}\.wav$/);
    expect(welcome.earconAssets?.['ended']).toBe('');
    expect(welcome.earconAssets?.['dialing']).toBe('/earcons/dialing.wav');
    const dialing = await fetch(new URL('/earcons/dialing.wav', runtime.url));
    expect(dialing.status).toBe(200);
    expect(new Uint8Array(await dialing.arrayBuffer())).toEqual(
      await Bun.file('apps/web/earcons/dialing.wav').bytes(),
    );
    const settings = (await (
      await fetch(new URL('/v1/settings/earcons', runtime.url))
    ).json()) as EarconSettings;
    expect(Object.keys(settings.stockPreviews).sort()).toEqual(
      [
        'dialing',
        'ready',
        'ended',
        'lost',
        'restored',
        'standby',
        'wake',
        'working',
        'done',
      ].sort(),
    );
    const response = await fetch(new URL(path!, runtime.url));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect((await fetch(new URL(path!, runtime.url), { headers })).status).toBe(403);
    const foreign = await fetch(new URL(path!, runtime.url), {
      headers: { ...headers, Origin: 'https://foreign.invalid' },
    });
    expect(foreign.status).toBe(403);
    const config = (await (
      await fetch(new URL('/v1/config/effective', runtime.url), { headers })
    ).json()) as PublicConfig;
    expect(config.values.profile.earcon_assets?.['ready']).toBe('earcons/custom.wav');
    const stock = await fetch(new URL('/earcons/ended.wav', runtime.url));
    expect(stock.status).toBe(200);
    const actual = new Uint8Array(await stock.arrayBuffer());
    expect(actual).toEqual(await Bun.file('apps/web/earcons/ended.wav').bytes());
    expect(new DataView(actual.buffer).getUint32(24, true)).toBe(48000);
  } finally {
    socket.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
});

test('a missing custom WAV emits a clear startup warning while the server serves the stock sound', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-earcon-fallback-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.earcon_assets]
ready="earcons/missing.wav"
ended=""
`,
  );
  const warning = spyOn(console, 'warn').mockImplementation(() => {});
  let runtime: ReturnType<typeof start> | undefined;
  try {
    runtime = start({ cwd, home, port: 0 });
    expect(warning).toHaveBeenCalledTimes(1);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('Invalid earcon ready'));
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('Using stock sound /earcons/ready.wav'),
    );
    const response = await fetch(new URL('/earcons/ready.wav', runtime.url));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      await Bun.file('apps/web/earcons/ready.wav').bytes(),
    );
  } finally {
    warning.mockRestore();
    runtime?.close();
    rmSync(cwd, { force: true, recursive: true });
  }
});
