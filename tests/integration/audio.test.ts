import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { start } from '@ovh/server';
import { encodeAudio, decodeAudio } from '@ovh/core/contracts';
import type { AudioWelcome, AudioPacket } from '@ovh/core/contracts';
import { providerSockets, scheduler } from '../../packages/server/src/platform/provider';
import { listen } from '../../packages/server/src/platform/listener';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
  delete process.env['OVH_TEST_LIVE_CREDENTIAL'];
});
function options(live = false) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-audio-'));
  const home = join(root, 'global');
  mkdirSync(home);
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  if (live)
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile]\nmodel="gpt-live-1.1"\nvoice="nuri"\nbackend_model="test-backend"\nprompt="Test profile"\n[profile.live]\nadapter="gpt-live"\n',
    );
  return { cwd: root, home, port: 0 };
}
function browser(url: string) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
  socket.binaryType = 'arraybuffer';
  const queue: unknown[] = [];
  const waiting: ((value: unknown) => void)[] = [];
  socket.onmessage = ({ data }) => {
    const value: unknown =
      typeof data === 'string' ? JSON.parse(data) : new Uint8Array(data as ArrayBuffer);
    const pending = waiting.shift();
    if (pending) pending(value);
    else queue.push(value);
  };
  const opened = new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('Socket failed'));
  });
  const closed = new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
  cleanup.push(() => socket.close());
  return {
    socket,
    opened,
    closed,
    next: () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise<unknown>((resolve) => waiting.push(resolve)),
  };
}
test('real audio relay frames microphone/output, local clear sends no provider command, explicit finish closes Live', async () => {
  process.env['OVH_TEST_LIVE_CREDENTIAL'] = 'nonfunctional-test-value';
  const received: { type: string }[] = [];
  let authenticated = false;
  let providerClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    providerClosed = resolve;
  });
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      authenticated =
        request.headers.get('authorization') ===
        `Bearer ${process.env['OVH_TEST_LIVE_CREDENTIAL']}`;
      if (server.upgrade(request)) return;
      return new Response('upgrade', { status: 400 });
    },
    websocket: {
      message(socket, raw) {
        const event = JSON.parse(String(raw)) as { type: string; audio?: string };
        received.push({ type: event.type });
        if (event.type === 'session.start')
          socket.send(
            JSON.stringify({
              type: 'session.started',
              session: { expires_at: Math.floor(Date.now() / 1000) + 60 },
            }),
          );
        if (event.type === 'session.input_audio.append')
          socket.send(JSON.stringify({ type: 'session.output_audio.delta', delta: event.audio }));
        if (event.type === 'session.close') {
          socket.send(
            JSON.stringify({
              type: 'session.closed',
              usage: { seconds: 0 },
              reason: 'close_requested',
            }),
          );
          providerClosed();
        }
      },
    },
  });
  cleanup.push(() => {
    void peer.stop(true);
  });
  const runtime = start(options(true), {
    liveSockets: providerSockets('OVH_TEST_LIVE_CREDENTIAL', `ws://127.0.0.1:${peer.port}`),
  });
  cleanup.push(() => runtime.close());
  const client = browser(runtime.url);
  await client.opened;
  expect(client.socket.protocol).toBe('ovh.audio.v1');
  client.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  const welcome = (await client.next()) as AudioWelcome;
  expect(welcome.type).toBe('welcome');
  expect(await client.next()).toMatchObject({ type: 'ready' });
  const packet: AudioPacket = {
    header: {
      version: 1,
      clientGen: welcome.clientGen,
      providerGen: welcome.providerGen,
      playbackEpoch: welcome.playbackEpoch,
      segment: 0,
      position: 0,
      sampleRate: 24000,
      samples: 2,
    },
    samples: new Int16Array([200, -200]),
  };
  client.socket.send(encodeAudio(packet));
  const output = decodeAudio((await client.next()) as Uint8Array);
  expect(output.samples).toEqual(packet.samples);
  expect(output.header.playbackEpoch).toBe(welcome.playbackEpoch);
  client.socket.send(
    JSON.stringify({
      type: 'clear',
      clientGen: welcome.clientGen,
      providerGen: welcome.providerGen,
      playbackEpoch: welcome.playbackEpoch + 1,
      rendered: 1,
      discarded: 1,
    }),
  );
  packet.header.playbackEpoch++;
  packet.header.position += 2;
  client.socket.send(encodeAudio(packet));
  expect(decodeAudio((await client.next()) as Uint8Array).header.playbackEpoch).toBe(
    packet.header.playbackEpoch,
  );
  expect(received.map((e) => e.type)).toEqual([
    'session.start',
    'session.input_audio.append',
    'session.input_audio.append',
  ]);
  client.socket.send(JSON.stringify({ type: 'finish' }));
  await client.closed;
  await closed;
  expect(received.at(-1)?.type).toBe('session.close');
  expect(authenticated).toBe(true);
  expect(JSON.stringify(runtime.store.events(0))).not.toContain('nonfunctional-test-value');
  expect(JSON.stringify(runtime.store.events(0))).not.toContain('session.output_audio.delta');
}, 5000);
test('real socket enforces origin, authentication and subprotocol before attaching', async () => {
  const runtime = start(options());
  cleanup.push(() => runtime.close());
  const url = runtime.url + 'v1/audio';
  expect((await fetch(url)).status).toBe(400);
  expect((await fetch(url, { headers: { 'Sec-WebSocket-Protocol': 'ovh.audio.v1' } })).status).toBe(
    400,
  );
  expect((await fetch(url, { headers: { Origin: 'https://attacker.example' } })).status).toBe(403);
  const a = browser(runtime.url);
  await a.opened;
  a.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  await a.next();
  await a.next();
  const b = browser(runtime.url);
  await b.opened;
  b.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  await a.closed;
  const welcome = (await b.next()) as AudioWelcome;
  expect(welcome.clientGen).toBe(2);
  expect(welcome.providerGen).toBe(1);
  b.socket.send(JSON.stringify({ type: 'finish' }));
  await b.closed;
  const unauth = options();
  writeFileSync(join(unauth.home, 'config.toml'), 'config_version=1\n[auth]\nmode="token"\n');
  const protectedRuntime = start(unauth);
  cleanup.push(() => protectedRuntime.close());
  expect((await fetch(protectedRuntime.url + 'v1/audio')).status).toBe(401);
});
test('adapter and transport registry reject unknown implementations before opening a listener', () => {
  const opts = options();
  const path = join(opts.home, 'config.toml');
  for (const fields of [
    '[profile.live]\nadapter="unknown"',
    '[profile.live]\nadapter="gpt-live"\ntransport="unknown"',
    '[profile.live]\nadapter="gpt-live"',
  ]) {
    writeFileSync(path, `config_version=1\n${fields}\n`);
    expect(() => start(opts)).toThrow();
  }
  expect(() =>
    providerSockets('OVH_TEST_LIVE_CREDENTIAL').open({
      open() {},
      message() {},
      error() {},
      closed() {},
    }),
  ).toThrow('missing');
});
test('platform gracefully closes a provider with bounded fallback when no close acknowledgment arrives', async () => {
  process.env['OVH_TEST_LIVE_CREDENTIAL'] = 'nonfunctional-test-value';
  const peer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return;
      return new Response('upgrade');
    },
    websocket: { message() {} },
  });
  cleanup.push(() => {
    void peer.stop(true);
  });
  let closed!: () => void;
  const done = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const socket = providerSockets('OVH_TEST_LIVE_CREDENTIAL', `ws://127.0.0.1:${peer.port}`).open({
    open() {
      expect(socket.send('test')).toBe(true);
      socket.close();
    },
    message() {},
    error() {},
    closed,
  });
  expect(socket.send('before open')).toBe(false);
  await done;
  expect(socket.send('after close')).toBe(false);
  socket.close();
  let ran = false;
  const cancel = scheduler.after(0, () => {
    ran = true;
  });
  cancel();
  expect(ran).toBe(false);
}, 4000);
test('slow TCP consumer reaches the bounded sender without resending queued frames', async () => {
  let sent = 0;
  let bounded!: () => void;
  const done = new Promise<void>((resolve) => {
    bounded = resolve;
  });
  const server = listen('127.0.0.1', 0, () => Promise.resolve(new Response('fallback')), {
    authorize: () => undefined,
    relay: {
      attach(link) {
        const frame = new Uint8Array(48000);
        while (sent < 2000 && link.send(frame)) sent++;
        bounded();
      },
      detach() {},
      receive() {},
      close() {},
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  const socket = connect({ host: '127.0.0.1', port: server.port! }, () => {
    socket.write(
      `GET /v1/audio HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: ovh.audio.v1\r\n\r\n`,
    );
    socket.pause();
  });
  cleanup.push(() => socket.destroy());
  await done;
  expect(sent).toBeGreaterThan(1);
  expect(sent).toBeLessThan(2000);
});

test('real socket resumes with a rotated token and same provider, while old-generation receipts fail', async () => {
  const runtime = start(options());
  cleanup.push(() => runtime.close());
  const a = browser(runtime.url);
  await a.opened;
  a.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  const first = (await a.next()) as AudioWelcome;
  await a.next();
  a.socket.close();
  await a.closed;
  const b = browser(runtime.url);
  await b.opened;
  b.socket.send(
    JSON.stringify({
      type: 'hello',
      version: 1,
      resumeToken: first.resumeToken,
      lastPlayed: { segment: 0, samplePosition: 0 },
    }),
  );
  const resumed = (await b.next()) as AudioWelcome;
  await b.next();
  expect(resumed).toMatchObject({
    resumed: true,
    clientGen: first.clientGen + 1,
    providerGen: first.providerGen,
    playbackEpoch: first.playbackEpoch,
  });
  expect(resumed.resumeToken).not.toBe(first.resumeToken);
  b.socket.send(
    JSON.stringify({
      type: 'receipt',
      progress: {
        clientGen: first.clientGen,
        providerGen: first.providerGen,
        playbackEpoch: first.playbackEpoch,
        segment: 0,
        received: 2,
        rendered: 2,
        discarded: 0,
        missing: 0,
        concealed: 0,
        state: 'running',
        status: 'uncertain',
      },
    }),
  );
  b.socket.send(JSON.stringify({ type: 'finish' }));
  await b.closed;
  expect(runtime.store.events(0).some((event) => event.type === 'playback.receipt')).toBe(false);
});
