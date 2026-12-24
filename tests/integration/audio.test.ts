import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { taskText, effectiveConfig } from '@ovh/core';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { formatReport, report } from '@ovh/server';
import { FakeAgent } from '@ovh/agents';
import { encodeAudio, decodeAudio } from '@ovh/core/contracts';
import type { AudioWelcome, AudioPacket, AgentEvent } from '@ovh/core/contracts';
import { fitsAppend } from '../../packages/live/src/gpt-injection';
import { gptSockets } from '../live/transport';
import { scheduler } from '../../packages/server/src/platform/provider';
import { virtualTime } from '../unit/time';
import { fixture as relayFixture } from '../unit/relay-fixture';
import { listen } from '../../packages/server/src/platform/listener';
import { provider as gptPeer } from './live-tool-helper';
import { main } from '../../apps/cli';
import { answerOffers } from '../fixtures/voice-offer';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
  delete process.env['OVH_TEST_LIVE_CREDENTIAL'];
});
/** `websocket` is for the checks of its protocol and PCM audio only. */
function options(live = false, transport: 'webrtc' | 'websocket' = 'webrtc') {
  const root = mkdtempSync(join(tmpdir(), 'ovh-audio-'));
  const home = join(root, 'global');
  mkdirSync(home);
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  if (live)
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile]\nprompt="Test profile"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "test-backend"\ntransport = "' +
        transport +
        '"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test-backend"\napi_key = "env:OPENAI_API_KEY"\n',
    );
  return { cwd: root, home, port: 0 };
}
function browser(url: string) {
  const Socket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const socket = new Socket(url.replace('http:', 'ws:') + 'v1/audio', {
    protocols: ['ovh.audio.v1'],
    headers: { 'User-Agent': 'OVH audio test browser' },
  });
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
  const received: { type: string; session?: object }[] = [];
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
        const event = JSON.parse(String(raw)) as { type: string; audio?: string; session?: object };
        received.push(event);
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
  const runtime = start(options(true, 'websocket'), {
    liveSockets: gptSockets('OVH_TEST_LIVE_CREDENTIAL', `ws://127.0.0.1:${peer.port}`),
  });
  cleanup.push(() => runtime.close());
  const client = browser(runtime.url);
  await client.opened;
  expect(client.socket.protocol).toBe('ovh.audio.v1');
  client.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  const welcome = (await client.next()) as AudioWelcome;
  expect(welcome.type).toBe('welcome');
  expect(await client.next()).toMatchObject({ type: 'ready' });
  expect(received[0]).toHaveProperty(
    'session.instructions',
    expect.stringContaining('Test profile'),
  );
  expect(received[0]).not.toHaveProperty(
    'session.instructions',
    expect.stringContaining('Wait until the caller has finished speaking'),
  );
  expect(received[0]).not.toHaveProperty('session.wake_policy');
  expect(received[0]).not.toHaveProperty('session.turn_detection');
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
      reason: 'device',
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
test('a hearing PCM frame with capture off creates no capture file, store rows or report data', async () => {
  const config = options();
  const runtime = start(config);
  cleanup.push(() => runtime.close());
  const client = browser(runtime.url);
  await client.opened;
  client.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  const welcome = (await client.next()) as AudioWelcome;
  expect(welcome.hearingCapture).toBeUndefined();
  const { clientGen, providerGen, playbackEpoch } = welcome;
  const pcm = btoa('capture-off-diagnostic-1');
  client.socket.send(
    JSON.stringify({
      type: 'hearing_pcm',
      clientGen,
      providerGen,
      playbackEpoch,
      timeMs: Date.now(),
      rate: 24000,
      frame: 128,
      pcm,
    }),
  );
  client.socket.send(
    JSON.stringify({ type: 'diagnostic', clientGen, providerGen, playbackEpoch, time: 0 }),
  );
  client.socket.send(JSON.stringify({ type: 'finish' }));
  await client.closed;
  const events = runtime.store.events(0);
  const id = events[0]!.sessionId;
  expect(events.some((event) => event.type === 'playback.diagnostic')).toBe(true);
  for (const artifact of [events, runtime.store.snapshot(id), report(config, id)]) {
    const serialized = JSON.stringify(artifact);
    expect(serialized).not.toContain(pcm);
    expect(serialized).not.toContain('hearing_pcm');
  }
  expect(existsSync(join(config.home, 'hearing-capture'))).toBe(false);
  runtime.close();
  const persisted = readFileSync(join(config.home, 'state', 'runtime.sqlite'), 'utf8');
  expect(persisted).not.toContain(pcm);
  expect(persisted).not.toContain('hearing_pcm');
});

test('real socket enforces origin, authentication and subprotocol before attaching', async () => {
  const runtime = start({ ...options(), hearingCaptureSeconds: 120 });
  cleanup.push(() => runtime.close());
  const url = runtime.url + 'v1/audio';
  expect((await fetch(url)).status).toBe(400);
  expect((await fetch(url, { headers: { 'Sec-WebSocket-Protocol': 'ovh.audio.v1' } })).status).toBe(
    400,
  );
  expect((await fetch(url, { headers: { Origin: 'https://attacker.example' } })).status).toBe(403);
  expect(
    (
      await fetch(url, {
        headers: { Forwarded: 'for=192.0.2.12', 'Sec-WebSocket-Protocol': 'ovh.audio.v1' },
      })
    ).status,
  ).toBe(403);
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
  expect(welcome.hearingCapture).toBe(true);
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
    gptSockets('OVH_TEST_LIVE_CREDENTIAL').open({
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
  const socket = gptSockets('OVH_TEST_LIVE_CREDENTIAL', `ws://127.0.0.1:${peer.port}`).open({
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
test('provider WebSocket classifies real HTTP upgrade rejection separately from a server outage', async () => {
  process.env['OVH_TEST_LIVE_CREDENTIAL'] = 'nonfunctional-test-value';
  for (const status of [400, 401, 403, 404, 422, 408, 409, 429, 500, 503]) {
    const peer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response(null, { status }),
    });
    try {
      const failure = await new Promise<'rejected' | undefined>((resolve) => {
        gptSockets('OVH_TEST_LIVE_CREDENTIAL', `ws://127.0.0.1:${peer.port}`).open({
          open() {},
          closed() {},
          message() {},
          error: resolve,
        });
      });
      expect(failure).toBe([400, 401, 403, 404, 422].includes(status) ? 'rejected' : undefined);
    } finally {
      await peer.stop(true);
    }
  }
});

test('a large socket burst drains in order without losing or resending frames', async () => {
  const count = 256;
  const server = listen('127.0.0.1', 0, () => Promise.resolve(new Response('fallback')), {
    authorize: () => ({ localBrowser: false, caller: 'test' }),
    relay: {
      attach(link) {
        for (let index = 0; index < count; index++) {
          const frame = new Uint8Array(48000);
          new DataView(frame.buffer).setUint16(0, index);
          expect(link.send(frame)).toBe(true);
        }
      },
      detach() {},
      revoke() {},
      receive() {},
      close() {},
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/v1/audio`, 'ovh.audio.v1');
  cleanup.push(() => socket.close());
  socket.binaryType = 'arraybuffer';
  const received = await new Promise<number[]>((resolve, reject) => {
    const indices: number[] = [];
    socket.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      indices.push(new DataView(data).getUint16(0));
      if (indices.length === count) resolve(indices);
    };
    socket.onclose = () => reject(new Error('WebSocket closed before queued frames drained'));
  });
  expect(received).toEqual(Array.from({ length: count }, (_, index) => index));
});

test('a stalled TCP receiver reaches the send queue limit', async () => {
  let complete!: (sent: number) => void;
  const accepted = new Promise<number>((resolve) => {
    complete = resolve;
  });
  const server = listen('127.0.0.1', 0, () => Promise.resolve(new Response('fallback')), {
    authorize: () => ({ localBrowser: false, caller: 'test' }),
    relay: {
      attach(link) {
        const frame = new Uint8Array(48000);
        let sent = 0;
        while (sent < 1024 && link.send(frame)) sent++;
        if (sent < 1024) link.close();
        complete(sent);
      },
      detach() {},
      revoke() {},
      receive() {},
      close() {},
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  const socket = rawAudioSocket(server.port!);
  socket.pause();
  const sent = await accepted;
  expect(sent).toBeGreaterThan(300);
  expect(sent).toBeLessThan(1024);
});

function rawAudioSocket(port: number) {
  const socket = connect({ host: '127.0.0.1', port }, () => {
    socket.write(
      `GET /v1/audio HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: ovh.audio.v1\r\n\r\n`,
    );
  });
  cleanup.push(() => socket.destroy());
  return socket;
}

function observeIdleAudioSocket(idleSeconds: number) {
  const launch = options();
  writeFileSync(
    join(launch.home, 'config.toml'),
    `config_version=1\n[server]\naudio_websocket_idle_seconds=${idleSeconds}\n`,
  );
  const runtime = start(launch);
  cleanup.push(() => runtime.close());
  const socket = rawAudioSocket(Number(new URL(runtime.url).port));
  const opened = Promise.withResolvers<void>();
  const frames: number[] = [];
  const firstFrame = Promise.withResolvers<number>();
  let bytes = Buffer.alloc(0);
  socket.on('error', opened.reject);
  socket.on('data', (data) => {
    bytes = Buffer.concat([bytes, typeof data === 'string' ? Buffer.from(data) : data]);
    const end = bytes.indexOf('\r\n\r\n');
    if (end === -1) return;
    if (!bytes.toString().startsWith('HTTP/1.1 101'))
      return opened.reject(new Error('Upgrade failed'));
    opened.resolve();
    const frame = bytes[end + 4];
    if (frame !== undefined) {
      frames.push(frame & 0x0f);
      firstFrame.resolve(frame & 0x0f);
    }
  });
  return { opened: opened.promise, firstFrame: firstFrame.promise, frames };
}

test('audio WebSocket sends a protocol ping before the configured idle deadline', async () => {
  const disabled = observeIdleAudioSocket(0);
  await disabled.opened;
  const enabled = observeIdleAudioSocket(8);
  await enabled.opened;
  expect(await enabled.firstFrame).toBe(9);
  expect(disabled.frames).toEqual([]);
}, 12_000);

test('real socket resumes with a rotated token and same provider, while old-generation receipts fail', async () => {
  // Exercise the real listener and relay without unrelated bootstrap work or wall-clock expiry.
  const f = relayFixture();
  cleanup.push(() => f.done());
  let detached!: () => void;
  const away = new Promise<void>((resolve) => {
    detached = resolve;
  });
  const server = listen('127.0.0.1', 0, () => Promise.resolve(new Response('fallback')), {
    authorize: () => ({ localBrowser: false, caller: 'test' }),
    relay: {
      attach: (link) => f.relay.attach(link),
      receive: (link, data) => f.relay.receive(link, data),
      revoke: (link) => f.relay.revoke(link),
      close: () => f.relay.close(),
      detach(link) {
        f.relay.detach(link);
        detached();
      },
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  const runtime = { url: server.url.toString(), store: f.store };
  const a = browser(runtime.url);
  await a.opened;
  a.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  const first = (await a.next()) as AudioWelcome;
  await a.next();
  a.socket.close();
  await a.closed;
  await away;
  expect(f.state().state).toBe('client_away');
  f.time.advance(1000);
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

test('real client socket survives idle closure and delivers the local onset once before live PCM after delayed provider ready', async () => {
  const launch = options(true);
  writeFileSync(
    join(launch.home, 'config.toml'),
    'config_version=1\n[profile]\nprompt="Test profile"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "test-backend"\ntransport = "websocket"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test-backend"\napi_key = "env:OPENAI_API_KEY"\n[profile.idle]\npolicy="auto"\ncloseAfterSeconds=1\ninputBufferSeconds=1\n[profile.recovery]\nrenewalMinSeconds=1\n',
  );
  const audio: string[] = [];
  let connections = 0;
  let makeReady!: () => void;
  let resolveLive!: () => void;
  const liveFrame = new Promise<void>((resolve) => {
    resolveLive = resolve;
  });
  const runtime = start(launch, {
    liveSockets: {
      open(events) {
        connections++;
        queueMicrotask(() => events.open());
        return {
          send(raw) {
            const event = JSON.parse(raw) as { type: string; audio?: string };
            if (event.type === 'session.start') {
              const ready = () =>
                events.message(JSON.stringify({ type: 'session.started', session: {} }));
              if (connections === 1) ready();
              else makeReady = ready;
            }
            if (event.type === 'session.input_audio.append') {
              audio.push(event.audio!);
              if (audio.length === 3) resolveLive();
            }
            return true;
          },
          close() {},
        };
      },
    },
  });
  cleanup.push(() => runtime.close());
  const client = browser(runtime.url);
  await client.opened;
  client.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
  const welcome = (await client.next()) as AudioWelcome;
  expect(await client.next()).toMatchObject({ type: 'ready' });
  expect(await client.next()).toMatchObject({ reason: 'power', power: 'closed' });
  expect(client.socket.readyState).toBe(WebSocket.OPEN);
  const generations = {
    clientGen: welcome.clientGen,
    providerGen: welcome.providerGen,
    playbackEpoch: welcome.playbackEpoch,
  };
  const packet = (samples: number[], position: number): AudioPacket => ({
    header: {
      version: 1,
      ...generations,
      segment: position,
      position,
      sampleRate: 24000,
      samples: samples.length,
    },
    samples: new Int16Array(samples),
  });
  client.socket.send(JSON.stringify({ type: 'power', state: 'wake', ...generations }));
  client.socket.send(encodeAudio(packet([1111, 2222], 0)));
  client.socket.send(encodeAudio(packet([3333, 4444], 2)));
  expect(await client.next()).toMatchObject({ power: 'waking' });
  expect(await client.next()).toMatchObject({ reason: 'reconnecting' });
  const changed = (await client.next()) as { providerGen: number; playbackEpoch: number };
  expect(changed).toMatchObject({ reason: 'provider_generation' });
  generations.providerGen = changed.providerGen;
  generations.playbackEpoch = changed.playbackEpoch;
  let unsubscribe = () => {};
  const drainedInput = new Promise<void>((resolve) => {
    unsubscribe = runtime.store.subscribe((event) => {
      if (event.type === 'playback.diagnostic') {
        unsubscribe();
        resolve();
      }
    });
  });
  cleanup.push(() => unsubscribe());
  client.socket.send(
    JSON.stringify({ type: 'diagnostic', ...generations, time: 0, queueSamples: 0 }),
  );
  await drainedInput;
  expect(audio).toEqual([]);
  expect(connections).toBe(2);
  makeReady();
  expect(await client.next()).toMatchObject({ type: 'ready' });
  expect(await client.next()).toMatchObject({ power: 'active' });
  client.socket.send(encodeAudio(packet([5555, 6666], 4)));
  await liveFrame;
  expect(
    audio.map((value) => {
      const bytes = Buffer.from(value, 'base64');
      return Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readInt16LE(index * 2));
    }),
  ).toEqual([
    [1111, 2222],
    [3333, 4444],
    [5555, 6666],
  ]);
  expect(runtime.store.events(0).filter((event) => event.type === 'wake.ready')).toHaveLength(1);
  client.socket.send(JSON.stringify({ type: 'finish' }));
  await client.closed;
}, 10000);

test('agent completion wakes a closed provider through the shared signal and injects its real durable state', async () => {
  const launch = options(true);
  writeFileSync(
    join(launch.home, 'config.toml'),
    'config_version=1\n[profile]\nprompt="Test profile"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "test-backend"\ntransport = "webrtc"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test-backend"\napi_key = "env:OPENAI_API_KEY"\n[profile.idle]\npolicy="auto"\ncloseAfterSeconds=6\nwakeMinSeconds=0\n[profile.recovery]\nrenewalMinSeconds=1\n[profile.agents.worker]\nbackend="synthetic-completion"\n',
  );
  let connections = 0;
  let complete!: () => void;
  let resolveSubmitted!: () => void;
  const submitted = new Promise<void>((resolve) => {
    resolveSubmitted = resolve;
  });
  let resolveAnnounced!: () => void;
  const announced = new Promise<void>((resolve) => {
    resolveAnnounced = resolve;
  });
  const context: string[] = [];
  const commentary: string[] = [];
  const commentaryFrames: string[] = [];
  const runtime = start(launch, {
    agents: {
      backends: new Map([
        [
          'synthetic-completion',
          ({ id }) => {
            const backend = new FakeAgent(id);
            let listener!: (event: AgentEvent) => void;
            backend.subscribe = (value) => {
              listener = value;
              return () => {};
            };
            const submit = backend.submit.bind(backend);
            backend.submit = (input) => {
              const accepted = submit(input);
              complete = () =>
                listener({
                  type: 'completed',
                  agentId: id,
                  taskId: input.taskId,
                  backendGen: backend.backendGen,
                  output: 'Synthetic agent completed its task.',
                });
              return accepted;
            };
            return { backend, connect: () => Promise.resolve() };
          },
        ],
      ]),
    },
    liveSockets: {
      open(events) {
        connections++;
        queueMicrotask(() => events.open());
        return {
          send(raw) {
            const event = JSON.parse(raw) as { type: string; content?: string };
            if (event.type === 'session.start')
              events.message(JSON.stringify({ type: 'session.started', session: {} }));
            if (event.type === 'session.thinking.append') context.push(event.content!);
            if (event.type === 'session.commentary.append') {
              commentary.push(event.content!);
              commentaryFrames.push(raw);
              resolveAnnounced();
            }
            return true;
          },
          close() {},
        };
      },
    },
  });
  runtime.store.subscribe((event) => {
    const record = event.data as { id?: string; state?: string };
    if (
      event.type === 'record.changed' &&
      record.id?.startsWith('task_') &&
      record.state === 'running'
    )
      resolveSubmitted();
  });
  cleanup.push(() => runtime.close());
  const client = browser(runtime.url);
  await client.opened;
  answerOffers(client.socket);
  client.socket.send(JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'] }));
  const until = async (match: object) => {
    for (;;) {
      const event = (await client.next()) as Record<string, unknown>;
      if (Object.entries(match).every(([key, value]) => event[key] === value)) return;
    }
  };
  await until({ type: 'ready' });
  const accepted = runtime.agents.submit(
    'worker',
    taskText('Run a synthetic task.'),
    'wake-completion',
  );
  await submitted;
  expect(runtime.agents.result(accepted.taskId).state).toBe('running');
  await until({ power: 'closed' });
  expect(connections).toBe(1);
  expect(client.socket.readyState).toBe(WebSocket.OPEN);
  complete();
  await until({ power: 'waking' });
  await announced;
  expect(connections).toBe(2);
  expect(runtime.agents.result(accepted.taskId)).toMatchObject({
    state: 'completed',
    output: 'Synthetic agent completed its task.',
  });
  expect(runtime.attention.snapshot().count).toBe(1);
  expect(context).toEqual([effectiveConfig([], false).values.profile.strings['task_notice']!]);
  const parts = commentary.map(
    (content) =>
      (JSON.parse(content) as { external: { text: string; kind: string; id: string } }).external,
  );
  const state = parts.map((part) => part.text).join('');
  expect(JSON.parse(state)).toMatchObject({
    taskId: accepted.taskId,
    agent: 'worker',
    state: 'completed',
  });
  expect(state).not.toContain('Synthetic agent completed its task.');
  expect(parts.every((part) => part.kind === 'task_notice' && part.id.startsWith('att_'))).toBe(
    true,
  );
  expect(
    commentaryFrames.every((frame) =>
      fitsAppend((JSON.parse(frame) as { content: string }).content),
    ),
  ).toBe(true);
  client.socket.send(JSON.stringify({ type: 'finish' }));
  await client.closed;
}, 10000);

test('ovh call end finds an ephemeral listener, closes Live, and leaves call details in the report', async () => {
  const launch = options();
  const command = ['call', 'end', '--home', launch.home];
  const missing = await Promise.resolve(main(command)).catch((error: unknown) => error);
  expect(String(missing)).toContain('No running OVH server');
  writeFileSync(
    join(launch.home, 'config.toml'),
    'config_version=1\n[auth]\ntoken_env="OVH_TEST_CALL_CONTROL_TOKEN"\n',
  );
  process.env['OVH_TEST_CALL_CONTROL_TOKEN'] = 'synthetic-call-control-token-for-testing';
  cleanup.push(() => {
    delete process.env['OVH_TEST_CALL_CONTROL_TOKEN'];
  });
  const runtime = start(launch);
  cleanup.push(() => runtime.close());
  const client = browser(runtime.url);
  await client.opened;
  client.socket.send(JSON.stringify({ type: 'hello', version: 1, newStart: true }));
  expect(await client.next()).toMatchObject({ type: 'welcome' });
  expect(await client.next()).toMatchObject({ type: 'ready' });
  const running = report(launch);
  expect(running.call).toMatchObject({ active: true, userAgent: 'OVH audio test browser' });
  expect(typeof running.call?.startedAt).toBe('string');
  expect(running.call?.durationMs).toBeGreaterThanOrEqual(0);
  expect(formatReport(running)).toContain('Call: {"active":true');

  const end = async () => {
    const child = Bun.spawn(
      [process.execPath, 'apps/cli/index.ts', 'call', 'end', '--home', launch.home],
      {
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [exit, out, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ exit, error }).toEqual({ exit: 0, error: '' });
    return out.trim();
  };
  expect(await end()).toBe('Call ended.');
  expect(await client.next()).toMatchObject({ type: 'connection', reason: 'call_ended' });
  await client.closed;
  const finished = report(launch).call;
  expect(finished).toMatchObject({ active: false, startedAt: running.call?.startedAt });
  expect(finished?.durationMs).toBeGreaterThanOrEqual(running.call!.durationMs);
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await main(command);
    expect(log).toHaveBeenCalledWith('No call is running.');
  } finally {
    log.mockRestore();
  }
});

test.each([false, true])('GPT-Live reconnect after recent transcript: %s', async (active) => {
  const peer = gptPeer();
  const runtime = start(options(true), { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  const c = browser(runtime.url);
  await c.opened;
  answerOffers(c.socket);
  c.socket.send(
    JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
  );
  const until = async (type: string) => {
    for (;;) {
      const event = (await c.next()) as { type: string; reason?: string };
      if (event.type === type) return event;
    }
  };
  expect(await c.next()).toMatchObject({ type: 'welcome' });
  await until('ready');
  if (active) {
    peer.receive({ type: 'session.input_transcript.delta', delta: 'Recent speech' });
    expect(await c.next()).toMatchObject({ type: 'transcript', role: 'user' });
  }
  peer.disconnect();
  if (active) {
    for (;;) {
      const event = (await c.next()) as { type: string; providerGen?: number };
      if (event.type === 'ready') {
        expect(event.providerGen).toBe(2);
        break;
      }
    }
  } else {
    expect(await until('connection')).toMatchObject({ reason: 'provider_ended' });
    await c.closed;
  }
  expect(peer.requests.filter((request) => request['type'] === 'session.start')).toHaveLength(
    active ? 2 : 1,
  );
});

test.each([400, 401, 403, 404, 422, 408, 429, 500, 503])(
  'HTTP %s upgrades stop on rejection or recover with increasing delays',
  async (status) => {
    process.env['OVH_TEST_LIVE_CREDENTIAL'] = 'nonfunctional-test-value';
    const time = virtualTime();
    let attempts = 0;
    const peer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request, server) {
        if (++attempts <= 2) return new Response(null, { status });
        if (server.upgrade(request)) return;
        return new Response(null, { status: 400 });
      },
      websocket: {
        message(socket, raw) {
          if ((JSON.parse(String(raw)) as { type: string }).type === 'session.start')
            socket.send(JSON.stringify({ type: 'session.started' }));
        },
      },
    });
    cleanup.push(() => {
      void peer.stop(true);
    });
    const runtime = start(options(true, 'websocket'), {
      liveSockets: gptSockets('OVH_TEST_LIVE_CREDENTIAL', `ws://127.0.0.1:${peer.port}`),
      liveScheduler: time.scheduler,
    });
    cleanup.push(() => runtime.close());
    const client = browser(runtime.url);
    await client.opened;
    client.socket.send(JSON.stringify({ type: 'hello', version: 1 }));
    expect(await client.next()).toMatchObject({ type: 'welcome' });
    const until = async (type: string, reason?: string) => {
      for (;;) {
        const event = (await client.next()) as { type: string; reason?: string };
        if (event.type === type && (!reason || event.reason === reason)) return;
      }
    };
    if ([400, 401, 403, 404, 422].includes(status)) {
      await client.closed;
      expect(attempts).toBe(1);
      time.advance(1000);
      expect(attempts).toBe(1);
      return;
    }
    const openings = () =>
      runtime.store.events(0).filter((event) => event.type === 'provider.opened').length;
    await until('connection', 'reconnecting');
    expect(attempts).toBe(1);
    time.advance(249);
    expect(openings()).toBe(1);
    time.advance(1);
    expect(openings()).toBe(2);
    await until('connection', 'provider_generation');
    await until('connection', 'reconnecting');
    expect(attempts).toBe(2);
    time.advance(499);
    expect(openings()).toBe(2);
    time.advance(1);
    expect(openings()).toBe(3);
    await until('ready');
    expect(attempts).toBe(3);
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    expect(runtime.store.events(0).filter((event) => event.type === 'call.started')).toHaveLength(
      1,
    );
    expect(runtime.store.events(0).some((event) => event.type === 'call.ended')).toBe(false);
  },
);
