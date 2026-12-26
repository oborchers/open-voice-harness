import { expect, test } from 'bun:test';
import { parseAudioControl } from '@ovh/core';
import { decodeAudio, encodeAudio, retryDelay } from '@ovh/core/contracts';
import type {
  AudioContext,
  AudioWelcome,
  AudioPacket,
  PlaybackProgress,
} from '@ovh/core/contracts';
import { virtualTime } from './time';
import { rtcFixture } from './rtc-fixture';
import { VoiceClient } from '../../apps/web/client/controller';
import { callLabel } from '../../apps/web/state/call';
import type { CallState } from '../../apps/web/state/call';
import { createCall } from '../../apps/web/platform/call';
import type { ClientPorts, DeviceEvents } from '../../apps/web/client/ports';

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const welcome: AudioWelcome = {
  type: 'welcome',
  clientGen: 1,
  providerGen: 1,
  playbackEpoch: 1,
  detector: { implementation: 'manual' },
  player: {},
  earcons: true,
  strings: {
    ready: 'profile-ready',
    session_limit: 'Limit reached',
    cost_limit: 'Cost limit reached',
    wake_limit: 'Wake limit reached',
  },
  resumeToken: 'resume-token',
};
const progress: PlaybackProgress = {
  clientGen: 1,
  providerGen: 1,
  playbackEpoch: 1,
  segment: 0,
  received: 10,
  rendered: 4,
  discarded: 6,
  missing: 0,
  concealed: 20,
  state: 'running',
  status: 'uncertain',
};
function fixture(
  withPosition = false,
  withCapture = false,
  diagnosticEvents?: ClientPorts['diagnosticEvents'],
  startup?: { connected: boolean; playTone: boolean },
  statusChanged?: ClientPorts['status'],
) {
  const records: string[] = [];
  const keys: string[] = [];
  const context: (AudioContext | undefined)[] = [];
  const output: boolean[] = [];
  let health = 0;
  let audioResumes = 0;
  let cursor = Promise.resolve<PlaybackProgress | undefined>(undefined);
  let finalPosition: Promise<PlaybackProgress> | undefined;
  const spoken: string[] = [];
  const time = virtualTime();
  let audio!: DeviceEvents;
  let network!: Parameters<ClientPorts['connect']>[0];
  let block = false;
  let fails = '';
  let prepare = Promise.resolve();
  let configure = Promise.resolve();
  const sent: (string | Uint8Array)[] = [];
  const states: string[] = [];
  const plays: string[] = [];
  const connectionSounds: (() => boolean)[] = [];
  const captureAtSound: (boolean | undefined)[] = [];
  const working = { played: 0, cut: 0 };
  const dialing: boolean[] = [];
  const providerCapture: boolean[] = [];
  const powers: string[] = [];
  const packets: AudioPacket[] = [];
  let creates = 0;
  let closes = 0;
  let stops = 0;
  let captureStops = 0;
  let phone = false;
  const closed: number[] = [];
  let confirmations = 0;
  let disconnected = 0;
  let peersClosed = 0;
  const answers: string[] = [];
  const unreported: Parameters<DeviceEvents['state']>[0][] = [];
  const stored: (string | undefined)[] = [];
  let offer = Promise.resolve<string | undefined>('offer');
  let endTone = Promise.resolve();
  let online = true;
  let networkChanged: ((online: boolean, stale?: boolean) => void) | undefined;
  const client = new VoiceClient({
    scheduler: time.scheduler,
    networkEvents(listener) {
      networkChanged = listener;
      listener(online);
      return () => {
        networkChanged = undefined;
      };
    },
    checkConnection: () => Promise.resolve(true),
    ...(startup ? { startupClock: () => Date.parse(time.clock.now()) } : {}),
    ...(diagnosticEvents ? { diagnosticEvents } : {}),
    health: () => {
      health++;
    },
    output: (playing) => output.push(playing),
    key: (action) => void keys.push(action),
    resume: { write: (token) => void stored.push(token) },
    context: (snapshot) => context.push(snapshot),
    record: (event, detail) => records.push(event + ': ' + detail),
    status: (state, message) => {
      states.push(state);
      statusChanged?.(state, message);
    },
    device(events) {
      if (fails === 'create') throw new Error('device failed');
      audio = events;
      const own = ++creates;
      return {
        ...(phone ? { tapForCapture: true } : {}),
        ...(withPosition ? { position: () => cursor } : {}),
        finalPosition: () => finalPosition,
        audioPaths: () => ({
          capture: 'running' as const,
          playback: audioResumes > 0,
          held: false,
          connection: 0,
        }),
        resumeAudio: () => {
          audioResumes++;
          return Promise.resolve();
        },
        ...(withCapture
          ? {
              stopCapture() {
                captureStops++;
                return 0;
              },
            }
          : {}),
        offer: () => offer,
        answer(sdp) {
          answers.push(sdp);
          return Promise.resolve();
        },
        rtcProviderReady: (ready) => providerCapture.push(ready),
        ...(startup ? { rtcConnected: () => startup.connected } : {}),
        confirmUser() {
          confirmations++;
        },
        disconnect() {
          peersClosed++;
        },
        reportReception: () => unreported.splice(0).forEach((state) => events.state(state)),
        say(text) {
          spoken.push(text);
          return Promise.resolve();
        },
        prepare() {
          return fails === 'prepare' ? Promise.reject(new Error('permission denied')) : prepare;
        },
        configure() {
          return configure;
        },
        receive(packet) {
          packets.push(packet);
        },
        power(state) {
          powers.push(state);
        },
        stop() {
          stops++;
        },
        setDialing: (active) => void dialing.push(active),
        workingTone() {
          working.played++;
          return () => void working.cut++;
        },
        play(name, started, wanted) {
          plays.push(name);
          if (wanted) {
            connectionSounds.push(wanted);
            captureAtSound.push(providerCapture.at(-1));
          }
          if (name === 'ended') return endTone;
          if (startup?.playTone) started?.();
          return fails === 'play' ? Promise.reject(new Error('tone failed')) : Promise.resolve();
        },
        close() {
          closes++;
          closed.push(own);
          return fails === 'close' ? Promise.reject(new Error('close failed')) : Promise.resolve();
        },
      };
    },
    connect(events) {
      if (fails === 'connect') throw new Error('socket failed');
      network = events;
      return {
        send(data) {
          if (block) return false;
          sent.push(data);
          return true;
        },
        close() {
          disconnected++;
        },
      };
    },
  });
  return {
    client,
    keys,
    records,
    context,
    output,
    get health() {
      return health;
    },
    get confirmations() {
      return confirmations;
    },
    get captureStops() {
      return captureStops;
    },
    closed,
    onPhone() {
      phone = true;
    },
    spoken,
    answers,
    unreported,
    stored,
    get peersClosed() {
      return peersClosed;
    },
    deferOffer(value: Promise<string | undefined>) {
      offer = value;
    },
    cursor(value: Promise<PlaybackProgress | undefined>) {
      cursor = value;
    },
    finalPosition(value: Promise<PlaybackProgress>) {
      finalPosition = value;
    },
    time,
    sent,
    states,
    plays,
    connectionSounds,
    captureAtSound,
    working,
    dialing,
    providerCapture,
    networkOnline(value: boolean) {
      online = value;
      networkChanged?.(value);
    },
    returnFromBackground() {
      networkChanged?.(true, true);
    },
    powers,
    packets,
    get audio() {
      return audio;
    },
    get network() {
      return network;
    },
    get counts() {
      return { creates, closes, stops, disconnected };
    },
    fail(value: string) {
      fails = value;
    },
    congest(value = true) {
      block = value;
    },
    deferPrepare(value: Promise<void>) {
      prepare = value;
    },
    deferConfigure(value: Promise<void>) {
      configure = value;
    },
    deferEndTone(value: Promise<void>) {
      endTone = value;
    },
    async start(exchanged?: () => void) {
      await client.start(exchanged);
      network.open();
      network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
      network.data(JSON.stringify(welcome));
      await settle();
    },
  };
}
function transcript(
  f: ReturnType<typeof fixture>,
  role: 'user' | 'assistant',
  text: string,
  responseId?: string,
  providerGen = 1,
) {
  f.network.data(JSON.stringify({ type: 'transcript', providerGen, role, text, responseId }));
}

for (const resumed of [false, true]) {
  test(`voice exchange after replacement with resumed=${resumed}`, async () => {
    const f = fixture();
    let exchanges = 0;
    await f.start(() => exchanges++);
    expect(exchanges).toBe(0);
    transcript(f, 'user', 'Can you hear me?');
    expect(exchanges).toBe(0);

    const old = f.network;
    old.closed();
    f.time.advance(1000);
    f.network.open();
    f.network.data(JSON.stringify({ ...welcome, clientGen: 2, resumed }));
    f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
    await settle();
    old.data(JSON.stringify({ type: 'transcript', providerGen: 1, role: 'user', text: 'Old' }));
    transcript(f, 'assistant', resumed ? 'Yes.' : 'Good morning.', 'earlier');
    expect(exchanges).toBe(resumed ? 1 : 0);

    transcript(f, 'user', 'What is seven plus two?');
    transcript(f, 'assistant', ' More from the earlier response.', 'earlier');
    expect(exchanges).toBe(resumed ? 1 : 0);
    transcript(f, 'assistant', 'Nine.', 'answer');
    expect(exchanges).toBe(1);
    await f.client.finish();
  });
}

test('a key the server asks for reaches the call keys and nothing else', async () => {
  const f = fixture();
  await f.start();
  const states = [...f.states];
  f.network.data(JSON.stringify({ type: 'key', action: 'microphone_off' }));
  f.network.data(JSON.stringify({ type: 'key', action: 'sound_on' }));
  await settle();
  expect(f.keys).toEqual(['microphone_off', 'sound_on']);
  expect(f.states).toEqual(states);
  await f.client.finish();
});

test('the open reception report is sent before hanging up drops device events', async () => {
  const f = fixture();
  await f.start();
  f.unreported.push({ time: 3, reception: { connection: 0, announcedMs: 2 } });
  await f.client.finish();
  const reports = f.sent.filter((data) => typeof data === 'string' && data.includes('"reception"'));
  expect(reports).toHaveLength(1);
});

test('the microphone is open before the connection sound is requested', async () => {
  const f = fixture();
  await f.start();
  expect(f.captureAtSound).toEqual([true]);
  await f.client.finish();
});

test('the connection sound is no longer wanted once the call reconnects or ends', async () => {
  for (const interrupt of ['reconnecting', 'hangup']) {
    const f = fixture();
    await f.start();
    const wanted = f.connectionSounds.at(-1)!;
    expect(wanted()).toBe(true);
    if (interrupt === 'hangup') await f.client.finish();
    else f.network.data(JSON.stringify({ type: 'connection', reason: 'reconnecting' }));
    expect(wanted()).toBe(false);
    await f.client.finish();
  }
});

test('a provider change or hangup cannot turn an unanswered question into an exchange', async () => {
  const f = fixture();
  let exchanges = 0;
  await f.start(() => exchanges++);
  transcript(f, 'user', 'Can you hear me?');
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'provider_generation', providerGen: 2 }),
  );
  await settle();
  transcript(f, 'assistant', 'Old answer.', 'old');
  transcript(f, 'assistant', 'Hello!', 'greeting', 2);
  expect(exchanges).toBe(0);
  transcript(f, 'user', 'What is seven plus two?', undefined, 2);
  const old = f.network;
  await f.client.finish();
  old.data(JSON.stringify({ type: 'transcript', providerGen: 2, role: 'assistant', text: 'Late' }));
  await f.start(() => exchanges++);
  transcript(f, 'assistant', 'Hello again!', 'new-greeting');
  expect(exchanges).toBe(0);
  transcript(f, 'user', 'Can you hear me?');
  transcript(f, 'assistant', 'Yes.');
  expect(exchanges).toBe(1);
  await f.client.finish();
});

test('a late voice caption timed before the question cannot complete the exchange', async () => {
  const f = fixture();
  let exchanges = 0;
  await f.start(() => exchanges++);
  const send = (role: 'user' | 'assistant', text: string, startMs: number, endMs: number) => {
    f.network.data(
      JSON.stringify({
        type: 'transcript',
        providerGen: 1,
        role,
        text,
        providerTiming: { startMs, endMs },
      }),
    );
  };
  send('assistant', 'Good morning.', 0, 1000);
  send('user', 'Can you hear me?', 2500, 3200);
  send('assistant', 'Welcome.', 1200, 1800);
  expect(exchanges).toBe(0);
  send('assistant', 'Yes.', 3300, 3600);
  expect(exchanges).toBe(1);
  await f.client.finish();
});

test('context snapshots survive transport renewal and reset for a new provider generation', async () => {
  const f = fixture();
  await f.start();
  const reading: AudioContext = {
    type: 'context',
    providerGen: 1,
    adapter: 'gemini-live',
    model: 'gemini-4-live',
    receivedAt: '2026-12-14T12:00:00Z',
    reading: { source: 'prompt-estimate', ratio: 0.5, limit: 131072 },
  };
  const send = (frame: object) => f.network.data(JSON.stringify(frame));
  send(reading);
  send({ type: 'transportRenewed', providerGen: 1, phase: 'started' });
  send({ type: 'transportRenewed', providerGen: 1, phase: 'completed' });
  send({ type: 'connection', reason: 'provider_generation', providerGen: 1, playbackEpoch: 2 });
  send({ ...welcome, resumed: true });
  expect(f.context).toEqual([undefined, reading]);

  send({ type: 'connection', reason: 'provider_generation', providerGen: 2, playbackEpoch: 3 });
  send(reading);
  expect(f.context).toEqual([undefined, reading, undefined]);
  const replacement: AudioContext = {
    ...reading,
    providerGen: 2,
    adapter: 'gpt-live',
    model: 'gpt-live-1.1',
    reading: { source: 'provider-measured', ratio: 0, limit: 128000 },
  };
  send(replacement);
  expect(f.context.at(-1)).toEqual(replacement);
  await f.client.finish();
});

test('the initial ready tone requires active ICE and records its actual scheduling', async () => {
  const startup = { connected: false, playTone: true };
  const f = fixture(false, false, undefined, startup);
  await f.client.start();
  f.time.advance(50);
  f.network.open();
  f.network.data(JSON.stringify({ ...welcome, transport: 'webrtc', startupTracing: true }));
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'webrtc_answer', providerGen: 1, sdp: 'answer' }),
  );
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.providerCapture).toEqual([true]);
  f.network.data(JSON.stringify({ type: 'rtc.disconnected', providerGen: 0 }));
  f.network.data(JSON.stringify({ type: 'rtc.disconnected', providerGen: 1 }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  expect(f.providerCapture).toEqual([true, false, true]);
  expect(f.client.phase).toBe('starting');
  expect(f.plays).toEqual([]);
  startup.connected = true;
  f.time.advance(150);
  f.audio.startup?.('ice_connected');
  f.audio.mediaReady?.();
  expect(f.client.phase).toBe('active');
  await settle();
  const marks = f.sent
    .map((raw) => parseAudioControl(JSON.parse(String(raw))))
    .flatMap((control) => (control.type === 'call_start' ? [control.mark] : []));
  expect(marks.map((mark) => mark.phase)).toEqual([
    'click',
    'conversation_selected',
    'socket_open',
    'welcome',
    'answer_received',
    'provider_ready',
    'device_configured',
    'ice_connected',
    'ready_tone_started',
  ]);
  expect(marks.at(-1)).toMatchObject({ sinceClickMs: 200 });
  f.audio.mediaReady?.();
  expect(f.plays).toEqual(['ready']);
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'provider_generation', providerGen: 2 }),
  );
  await settle();
  f.network.closed();
  f.time.advance(500);
  const before = f.sent.length;
  f.network.open();
  expect(
    f.sent.slice(before).map((raw) => parseAudioControl(JSON.parse(String(raw))).type),
  ).toEqual(['hello']);
  await f.client.finish();
});

test('a missing tone produces a skip observation, while older servers get no startup controls', async () => {
  for (const startupTracing of [true, false]) {
    const f = fixture(false, false, undefined, { connected: true, playTone: false });
    await f.client.start();
    f.network.open();
    f.network.data(JSON.stringify({ ...welcome, startupTracing }));
    f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
    await settle();
    const controls = f.sent.map((raw) => parseAudioControl(JSON.parse(String(raw))));
    expect(controls.some((control) => control.type === 'call_start')).toBe(startupTracing);
    expect(
      controls.some(
        (control) => control.type === 'call_start' && control.mark.phase === 'ready_tone_skipped',
      ),
    ).toBe(startupTracing);
    await f.client.finish();
  }
});
test('browser diagnostics use the current control connection and remove the listeners on finish', async () => {
  let report: Parameters<NonNullable<ClientPorts['diagnosticEvents']>>[0] | undefined;
  const f = fixture(false, false, (record) => {
    report = record;
    record('error', 'Before welcome', 'early');
    return () => {
      report = undefined;
    };
  });
  await f.start();
  report?.('unhandledrejection', 'Bearer synthetic-value ' + 'trace '.repeat(900), 'current');
  const controls = f.sent.map((raw) => parseAudioControl(JSON.parse(String(raw))));
  const browser = controls.filter((control) => control.type === 'browser_error');
  expect(browser.map(({ id, part, kind }) => ({ id, part, kind }))).toEqual([
    { id: 'current', part: 0, kind: 'unhandledrejection' },
    { id: 'current', part: 1, kind: 'unhandledrejection' },
  ]);
  expect(browser.map(({ message }) => message).join('')).toBe('[redacted] ' + 'trace '.repeat(900));
  for (let n = 0; n < 25; n++) report?.('error', 'Repeated failure', String(n));
  const sent = f.sent.map((raw) => parseAudioControl(JSON.parse(String(raw))));
  expect(
    new Set(sent.flatMap((control) => (control.type === 'browser_error' ? [control.id] : []))).size,
  ).toBe(20);
  await f.client.finish();
  expect(report).toBeUndefined();
});

test('one tap creates device synchronously, waits for both readiness signals and sends framed microphone PCM', async () => {
  const f = fixture();
  const starting = f.client.start();
  expect(f.counts.creates).toBe(1);
  f.audio.audio({ type: 'mic', samples: new Int16Array(2), segment: 0, position: 0 });
  f.audio.state({ time: 0, audioState: 'running' });
  await starting;
  await f.client.start();
  expect(f.counts.creates).toBe(1);
  f.network.open();
  expect(parseAudioControl(JSON.parse(f.sent[0] as string))).toEqual({
    type: 'hello',
    version: 1,
    capabilities: ['rtc'],
    newStart: true,
  });
  f.network.data(new Uint8Array(0));
  f.network.data(JSON.stringify(welcome));
  await settle();
  expect(f.client.phase).toBe('starting');
  f.audio.audio({ type: 'mic', samples: new Int16Array(2), segment: 0, position: 0 });
  expect(f.sent).toHaveLength(1);
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.plays).toEqual(['ready']);
  expect(f.states.at(-1)).toBe('profile-ready');
  const samples = new Int16Array([100, -100]);
  f.audio.audio({ type: 'mic', samples, segment: 7, position: 480 });
  const packet = decodeAudio(f.sent.at(-1) as Uint8Array);
  expect(packet.samples).toEqual(samples);
  expect(packet.header).toMatchObject({
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 1,
    segment: 7,
    position: 480,
  });
  f.network.data(encodeAudio(packet));
  await settle();
  expect(f.packets).toEqual([packet]);
  f.client.stopPlayback();
  await f.client.finish();
  f.client.stopPlayback();
  expect(f.counts).toEqual({ creates: 1, closes: 1, stops: 2, disconnected: 1 });
  f.network.open();
  f.network.closed();
  f.network.data('invalid after close');
  f.audio.error();
  expect(f.client.phase).toBe('idle');
});
test('clear and receipts preserve actual counts, never fabricate heard, and contain actual flush frames', async () => {
  const f = fixture();
  await f.start();
  f.audio.audio({
    type: 'stop',
    stop: {
      epoch: 2,
      requestedFrame: 120,
      speechEvidence: 'transcript',
      flushFrame: 128,
      sampleRate: 24000,
      progress: { ...progress, playbackEpoch: 2, status: 'interrupted' },
    },
  });
  f.audio.audio({
    type: 'progress',
    rate: 24000,
    frame: 24000,
    quantum: 128,
    queue: 120,
    renderDelayMs: 650,
    targetMs: 120,
    playing: false,
    progress: { ...progress, playbackEpoch: 2 },
    metrics: {
      received: 10,
      rendered: 4,
      discarded: 6,
      missing: 0,
      concealed: 20,
      underruns: 1,
      rebufferings: 1,
    },
  });
  const controls = f.sent
    .filter((data): data is string => typeof data === 'string')
    .map((data) => parseAudioControl(JSON.parse(data)));
  expect(controls).toContainEqual({
    type: 'clear',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 2,
    rendered: 4,
    discarded: 6,
    reason: 'speech',
    speechEvidence: 'transcript',
  });
  expect(
    controls.some(
      (control) =>
        control.type === 'diagnostic' && control.flushFrame === 128 && control.sampleRate === 24000,
    ),
  ).toBe(true);
  expect(
    controls.some(
      (control) =>
        control.type === 'diagnostic' &&
        control.time === 1000 &&
        control.underruns === 1 &&
        control.renderDelayMs === 650,
    ),
  ).toBe(true);
  expect(controls).toContainEqual({
    type: 'media_output',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 2,
    time: 1000,
    playing: false,
  });
  expect(JSON.stringify(controls)).not.toContain('heard');
  expect(f.states.at(-1)).toBe('playback_latency_fault');
  f.audio.audio({
    type: 'progress',
    rate: 24000,
    frame: 48000,
    quantum: 128,
    queue: 30865,
    renderDelayMs: 0,
    targetMs: 120,
    playing: false,
    progress: { ...progress, playbackEpoch: 2 },
    metrics: {
      received: 10,
      rendered: 4,
      discarded: 6,
      missing: 0,
      concealed: 20,
      underruns: 1,
      rebufferings: 1,
    },
  });
  expect(f.states.at(-1)).toBe('active');
  f.audio.speech({ speaking: true, probability: 0.9, time: 1000, mode: 'barge-in' });
  f.audio.state({ time: 1000, audioState: 'suspended' });
  expect(f.states.at(-1)).toBe('suspended');
  f.audio.state({ time: 1100, audioState: 'running' });
  f.audio.audio({ type: 'prefix', samples: new Float32Array(2) });
  f.audio.audio({ type: 'vad', frame: new Float32Array(512) });
  await f.client.finish();
});
test('socket loss, malformed server data and congestion close resources and expose a lost tone', async () => {
  for (const reason of ['malformed', 'providerError', 'deviceError']) {
    const f = fixture();
    await f.start();
    if (reason === 'socket') f.network.closed();
    if (reason === 'malformed') f.network.data('{');
    if (reason === 'providerError')
      f.network.data(JSON.stringify({ type: 'error', providerGen: 1 }));
    if (reason === 'providerClosed') f.network.data(JSON.stringify({ type: 'closed' }));
    if (reason === 'congestMic') {
      f.congest();
      f.audio.audio({ type: 'mic', samples: new Int16Array(2), segment: 0, position: 0 });
    }
    if (reason === 'congestControl') {
      f.congest();
      f.audio.speech({ speaking: true, probability: 1, time: 0, mode: 'wake' });
    }
    if (reason === 'deviceError') f.audio.error();
    await settle();
    expect(f.client.phase).toBe('idle');
    expect(f.counts.closes).toBe(1);
    expect(f.counts.disconnected).toBe(1);
    expect(f.plays).toContain('lost');
    await f.client.finish();
    expect(f.counts.closes).toBe(1);
  }
});
test('permission, socket creation, tones and close failures surface without leaving a running session', async () => {
  for (const failure of ['create', 'prepare', 'connect', 'play', 'close']) {
    const f = fixture();
    f.fail(failure);
    await f.client.start();
    if (failure === 'connect') {
      f.time.advance(20000);
      expect(f.client.phase).toBe('reconnecting');
      await f.client.finish();
      expect(f.time.pending).toBe(0);
      continue;
    }
    if (failure === 'play' || failure === 'close') {
      f.network.open();
      f.network.data(JSON.stringify({ ...welcome, strings: {} }));
      f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
      await settle();
      if (failure === 'close') await f.client.finish();
    }
    await settle();
    expect(f.client.phase).toBe('idle');
    expect(f.states.at(-1)).toBe('error');
  }
});
test('ending during permission or detector loading cannot resurrect a client or open another provider', async () => {
  const f = fixture();
  let permit!: () => void;
  f.deferPrepare(
    new Promise((resolve) => {
      permit = resolve;
    }),
  );
  const starting = f.client.start();
  await f.client.finish();
  permit();
  await starting;
  expect(f.client.phase).toBe('idle');
  expect(f.sent).toHaveLength(0);
  const g = fixture();
  let ready!: () => void;
  g.deferConfigure(
    new Promise((resolve) => {
      ready = resolve;
    }),
  );
  await g.client.start();
  g.network.open();
  g.network.data(JSON.stringify(welcome));
  await g.client.finish();
  ready();
  await settle();
  expect(g.client.phase).toBe('idle');
  expect(g.plays).not.toContain('ready');
  g.audio.speech({ speaking: true, probability: 1, time: 0, mode: 'barge-in' });
  g.audio.state({ time: 0, audioState: 'closed' });
});

test('network reconnect keeps one device and sends rotated token with actual last played position', async () => {
  const f = fixture();
  await f.start();
  f.audio.audio({
    type: 'progress',
    rate: 24000,
    frame: 100,
    quantum: 128,
    queue: 0,
    renderDelayMs: 0,
    targetMs: 120,
    playing: false,
    progress: { ...progress, samplePosition: 4 },
    metrics: {
      received: 10,
      rendered: 4,
      discarded: 6,
      missing: 0,
      concealed: 20,
      underruns: 0,
      rebufferings: 0,
    },
  });
  const stale = f.network;
  f.network.closed();
  f.network.closed();
  expect(f.client.phase).toBe('reconnecting');
  expect(f.counts.closes).toBe(0);
  // Keep the provider peer alive until the replacement hello is accepted.
  expect(f.peersClosed).toBe(0);
  expect(f.providerCapture.at(-1)).toBe(false);
  f.time.advance(250);
  f.network.open();
  const hello = JSON.parse(f.sent.at(-1) as string) as unknown;
  expect(hello).toEqual({
    type: 'hello',
    version: 1,
    capabilities: ['rtc', 'resume-only'],
    resumeToken: 'resume-token',
    lastPlayed: { segment: 0, samplePosition: 4 },
  });
  stale.data('{');
  stale.closed();
  f.network.data(JSON.stringify({ ...welcome, clientGen: 2, resumeToken: 'rotated' }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.plays).toContain('restored');
  expect(f.counts.creates).toBe(1);
  await f.client.finish();
  expect(f.time.pending).toBe(0);
});

test('a call started offline uses newStart when the network returns', async () => {
  const f = fixture();
  f.networkOnline(false);
  await f.client.start();
  expect(f.sent).toHaveLength(0);
  f.networkOnline(true);
  f.network.open();
  expect(JSON.parse(f.sent.at(-1) as string)).toEqual({
    type: 'hello',
    version: 1,
    capabilities: ['rtc'],
    newStart: true,
  });
  await f.client.finish();
});

test('a hello rejected by the socket can still start the call on retry', async () => {
  const f = fixture();
  await f.client.start();
  f.congest();
  f.network.open();
  f.congest(false);
  f.time.advance(250);
  f.network.open();
  expect(JSON.parse(f.sent.at(-1) as string)).toEqual({
    type: 'hello',
    version: 1,
    capabilities: ['rtc'],
    newStart: true,
  });
  await f.client.finish();
});

test('a healthy call returns after thirty seconds away without another connection or recovery tones', async () => {
  const f = fixture();
  await f.start();
  f.time.advance(30_000);
  f.returnFromBackground();
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.counts.disconnected).toBe(0);
  expect(f.plays).toEqual(['ready']);
  expect(
    f.sent.filter(
      (data) =>
        typeof data === 'string' && (JSON.parse(data) as { type?: string }).type === 'hello',
    ),
  ).toHaveLength(1);
  await f.client.finish();
});

test('an ICE failure with the browser online replaces a silent control socket', async () => {
  const f = fixture();
  await f.start();
  const media = rtcFixture();
  media.events.control = (control) => f.audio.control?.(control);
  await media.open();
  const peer = media.peers[0]!;
  peer.connectionState = 'failed';
  peer.onconnectionstatechange?.();
  expect(f.client.phase).toBe('reconnecting');
  expect(f.providerCapture.at(-1)).toBe(false);
  expect(f.counts.disconnected).toBe(1);
  f.network.open();
  expect(JSON.parse(f.sent.at(-1) as string)).toMatchObject({
    capabilities: ['rtc', 'resume-only'],
    resumeToken: 'resume-token',
  });
  await f.client.finish();
  media.rtc.closePeer();
  expect(media.time.pending).toBe(0);
});

for (const loss of ['before open', 'before welcome', 'after token rotation']) {
  test(`an automatic attempt after socket loss ${loss} preserves the known hello outcome`, async () => {
    const f = fixture(false, true);
    if (loss === 'after token rotation') {
      await f.start();
      f.network.closed();
      f.time.advance(4000);
      f.network.open();
      // The server accepted this reconnect, but its rotated token never arrived.
    } else {
      await f.client.start();
      if (loss === 'before welcome') f.network.open();
    }
    f.network.closed();
    f.time.advance(4000);
    f.network.open();
    expect(JSON.parse(f.sent.at(-1) as string)).toEqual({
      type: 'hello',
      version: 1,
      capabilities: loss === 'before open' ? ['rtc'] : ['rtc', 'resume-only'],
      ...(loss === 'before open' ? { newStart: true } : {}),
      ...(loss === 'after token rotation' ? { resumeToken: 'resume-token' } : {}),
    });
    const sent = f.sent.length;
    f.network.data(
      JSON.stringify({ type: 'connection', reason: 'resume_unavailable', providerGen: 1 }),
    );
    await settle();
    expect(f.client.phase).toBe('idle');
    expect(f.states.at(-1)).toBe('resume_unavailable');
    expect(f.captureStops).toBe(1);
    expect(f.counts.closes).toBe(1);
    expect(f.sent).toHaveLength(sent);
    expect(f.time.pending).toBe(0);
  });
}

test('explicit hangup after hello sends finish on its current link before welcome', async () => {
  const f = fixture(false, true);
  await f.client.start();
  f.network.open();
  await f.client.finish();
  expect(f.sent.map((data) => JSON.parse(data as string) as unknown)).toEqual([
    { type: 'hello', version: 1, capabilities: ['rtc'], newStart: true },
    { type: 'finish' },
  ]);
  expect(f.captureStops).toBe(1);
  expect(f.time.pending).toBe(0);
});

test('client retries past the old ceiling until canceled; takeover stays terminal', async () => {
  const f = fixture();
  await f.start();
  for (let i = 0; i < 10; i++) {
    f.network.closed();
    f.time.advance(30000);
  }
  await settle();
  expect(f.client.phase).toBe('reconnecting');
  await f.client.finish();
  expect(f.client.phase).toBe('idle');
  expect(f.time.pending).toBe(0);
  expect(f.plays).toEqual(['ready', 'lost']);
  expect(f.counts.creates).toBe(1);
  const g = fixture();
  await g.start();
  g.network.data(JSON.stringify({ type: 'connection', reason: 'taken_over', providerGen: 1 }));
  await settle();
  expect(g.client.phase).toBe('idle');
  expect(g.time.pending).toBe(0);
});
test('provider generation updates reuse the device and reject stale ready; terminal limit ends once', async () => {
  const f = fixture();
  await f.start();
  f.network.data(JSON.stringify({ type: 'connection', reason: 'reconnecting', providerGen: 1 }));
  f.network.data(
    JSON.stringify({
      type: 'connection',
      reason: 'provider_generation',
      providerGen: 2,
      playbackEpoch: 2,
    }),
  );
  await settle();
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('reconnecting');
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 2 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.counts.creates).toBe(1);
  f.network.data(JSON.stringify({ type: 'connection', reason: 'limit', providerGen: 2 }));
  await settle();
  expect(f.client.phase).toBe('idle');
  expect(f.spoken).toEqual(['Limit reached']);
  expect(f.time.pending).toBe(0);
});
test('a configured cost limit ends the call and also stops a refused new connection', async () => {
  const active = fixture();
  await active.start();
  active.network.data(JSON.stringify({ type: 'connection', reason: 'cost_limit', providerGen: 1 }));
  await settle();
  expect(active.client.phase).toBe('idle');
  expect(active.spoken).toEqual(['Cost limit reached']);
  const refused = fixture();
  await refused.client.start();
  refused.network.open();
  refused.network.data(
    JSON.stringify({ type: 'connection', reason: 'cost_limit', providerGen: 1 }),
  );
  await settle();
  expect(refused.client.phase).toBe('idle');
  expect(refused.time.pending).toBe(0);
});

test('microphone/control congestion triggers reconnect without closing capture', async () => {
  for (const control of [false, true]) {
    const f = fixture();
    await f.start();
    f.congest();
    if (control) f.audio.speech({ speaking: true, probability: 1, time: 0, mode: 'barge-in' });
    else f.audio.audio({ type: 'mic', samples: new Int16Array(2), segment: 0, position: 0 });
    expect(f.client.phase).toBe('reconnecting');
    expect(f.counts.closes).toBe(0);
    await f.client.finish();
    expect(f.time.pending).toBe(0);
  }
});

test('reconnect reads cursor before hello and ending cannot revive a pending cursor', async () => {
  const f = fixture(true);
  await f.client.start();
  f.cursor(Promise.resolve({ ...progress, samplePosition: 3 }));
  f.network.open();
  await settle();
  expect(JSON.parse(f.sent[0] as string)).toMatchObject({ lastPlayed: { samplePosition: 3 } });
  f.network.data(JSON.stringify(welcome));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  f.network.closed();
  f.time.advance(250);
  let resolve!: (value: PlaybackProgress | undefined) => void;
  f.cursor(
    new Promise((done) => {
      resolve = done;
    }),
  );
  f.network.open();
  await f.client.finish();
  resolve(progress);
  await settle();
  expect(f.client.phase).toBe('idle');
  const g = fixture(true);
  await g.client.start();
  g.cursor(Promise.reject(new Error('cursor failed')));
  g.network.open();
  await settle();
  expect(g.client.phase).toBe('idle');
});

test('terminal provider retry exhaustion has an audible failure signal and no reconnect', async () => {
  const f = fixture();
  await f.start();
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'provider_unavailable', providerGen: 1 }),
  );
  await settle();
  expect(f.client.phase).toBe('idle');
  expect(f.plays).toContain('lost');
  expect(f.time.pending).toBe(0);
});

test('successful reconnect resets the consecutive retry budget', async () => {
  const f = fixture();
  await f.start();
  for (let episode = 0; episode < 8; episode++) {
    f.network.closed();
    f.time.advance(250);
    f.network.open();
    f.network.data(JSON.stringify({ ...welcome, clientGen: episode + 2 }));
    f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
    await settle();
    expect(f.client.phase).toBe('active');
  }
  await f.client.finish();
});

test('closed provider keeps the client and device, speech sends wake before prefix and live frames', async () => {
  const f = fixture();
  await f.start();
  let providerGen = 1;
  const signal = (power: string) =>
    f.network.data(JSON.stringify({ type: 'connection', reason: 'power', power, providerGen }));
  signal('closed');
  await settle();
  expect(f.client.phase).toBe('standby');
  expect(f.powers).toEqual(['active', 'closed']);
  const before = f.sent.length;
  f.audio.audio({ type: 'mic', samples: new Int16Array([1]), segment: 0, position: 0 });
  expect(f.sent).toHaveLength(before);
  f.audio.speech({ speaking: true, mode: 'wake', probability: 1, time: 0 });
  expect(JSON.parse(f.sent.at(-2) as string)).toMatchObject({ type: 'power', state: 'wake' });
  signal('waking');
  f.network.data(
    JSON.stringify({
      type: 'connection',
      reason: 'provider_generation',
      providerGen: 2,
      playbackEpoch: 2,
    }),
  );
  expect(JSON.parse(f.sent.at(-1) as string)).toMatchObject({
    type: 'activity',
    speaking: true,
    providerGen: 2,
    playbackEpoch: 2,
  });
  f.audio.audio({ type: 'mic', samples: new Int16Array([123, 456]), segment: 1, position: 0 });
  expect(decodeAudio(f.sent.at(-1) as Uint8Array).samples).toEqual(new Int16Array([123, 456]));
  expect(f.powers).toEqual(['active', 'closed', 'active']);
  expect(f.plays).toEqual(['ready', 'standby', 'wake']);
  f.network.data(JSON.stringify({ type: 'connection', reason: 'reconnecting', providerGen: 1 }));
  expect(f.client.phase).toBe('waking');
  f.audio.audio({ type: 'wake', frame: 24000, rate: 24000, prefixSamples: 18000 });
  f.audio.audio({ type: 'wake', frame: 48000, rate: 24000, toRenderMs: 1000 });
  expect(JSON.parse(f.sent.at(-1) as string)).toMatchObject({
    type: 'diagnostic',
    wakeToRenderMs: 1000,
  });
  providerGen = 2;
  signal('active');
  signal('message_wake_unsupported');
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.counts.creates).toBe(1);
  expect(f.counts.closes).toBe(0);
  signal('standby');
  f.audio.audio({ type: 'mic', samples: new Int16Array([789]), segment: 2, position: 2 });
  expect(decodeAudio(f.sent.at(-1) as Uint8Array).samples[0]).toBe(789);
  f.network.data(JSON.stringify({ type: 'resumed', providerGen: 2, observation: 'observed' }));
  await settle();
  expect(f.client.phase).toBe('active');
  await f.client.finish();
});

test('closed capture and wake detector return to active after socket reconnect readiness', async () => {
  const f = fixture();
  await f.start();
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'power', power: 'closed', providerGen: 1 }),
  );
  await settle();
  expect(f.powers.at(-1)).toBe('closed');
  f.network.closed();
  f.time.advance(250);
  f.network.open();
  f.network.data(JSON.stringify({ ...welcome, clientGen: 2, providerGen: 2, playbackEpoch: 2 }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 2 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.powers.at(-1)).toBe('active');
  f.audio.audio({ type: 'mic', samples: new Int16Array([777]), segment: 0, position: 0 });
  expect(decodeAudio(f.sent.at(-1) as Uint8Array)).toMatchObject({
    header: { clientGen: 2, providerGen: 2 },
    samples: new Int16Array([777]),
  });
  await f.client.finish();
});

test('hourly wake limit speaks the distinct profile reason without a connection failure claim', async () => {
  const f = fixture();
  await f.start();
  f.network.data(JSON.stringify({ type: 'connection', reason: 'wake_limit', providerGen: 1 }));
  await settle();
  expect(f.spoken).toEqual(['Wake limit reached']);
  expect(f.client.phase).toBe('idle');
});

test('RTC controller signals offers, waits for media answer and sideband readiness and fences stale generations', async () => {
  const f = fixture();
  await f.client.start();
  f.network.open();
  f.network.data(JSON.stringify({ ...welcome, transport: 'webrtc' }));
  f.network.data(JSON.stringify({ type: 'rtc.offer_requested', providerGen: 1 }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('starting');
  expect(JSON.parse(f.sent.at(-1) as string)).toMatchObject({
    type: 'webrtc_offer',
    sdp: 'offer',
    providerGen: 1,
  });
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'webrtc_answer', providerGen: 0, sdp: 'stale' }),
  );
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'webrtc_answer', providerGen: 1, sdp: 'answer' }),
  );
  await settle();
  expect(f.answers).toEqual(['answer']);
  expect(f.client.phase).toBe('active');
  const before = f.sent.length;
  f.audio.audio({ type: 'mic', samples: new Int16Array(480), segment: 1, position: 0 });
  expect(f.sent).toHaveLength(before);
  f.audio.control?.({
    type: 'clear',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 2,
    rendered: 0,
    discarded: 0,
    reason: 'speech',
  });
  f.audio.speech({ speaking: false, probability: 0, time: 0, mode: 'barge-in' });
  expect(JSON.parse(f.sent.at(-1) as string)).toMatchObject({ playbackEpoch: 2 });
  f.network.data(JSON.stringify({ type: 'paused', providerGen: 0 }));
  expect(f.client.phase).toBe('active');
  f.network.data(JSON.stringify({ type: 'paused', providerGen: 1 }));
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'power', providerGen: 1, power: 'standby' }),
  );
  expect(f.plays.filter((p) => p === 'standby')).toHaveLength(1);
  f.network.data(JSON.stringify({ type: 'resumed', providerGen: 1 }));
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'power', providerGen: 1, power: 'active' }),
  );
  expect(f.plays.filter((p) => p === 'wake')).toHaveLength(1);
  f.network.data(JSON.stringify({ type: 'rtc.close_requested', providerGen: 1 }));
  expect(f.peersClosed).toBe(1);
  f.network.closed();
  expect(f.peersClosed).toBe(1);
  await f.client.finish();
});
test('RTC cancelled offer cannot send after finish or a new provider generation', async () => {
  const f = fixture();
  await f.start();
  let resolve!: (value: string) => void;
  f.deferOffer(
    new Promise((done) => {
      resolve = done;
    }),
  );
  f.network.data(JSON.stringify({ type: 'rtc.offer_requested', providerGen: 1 }));
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'provider_generation', providerGen: 2 }),
  );
  await settle();
  const before = f.sent.length;
  resolve('late');
  await settle();
  expect(f.sent).toHaveLength(before);
  f.network.data(JSON.stringify({ type: 'rtc.offer_requested', providerGen: 2 }));
  await f.client.finish();
  await settle();
  expect(f.client.phase).toBe('idle');
});

test('RTC epoch-only provider_generation preserves ready peer through urgent attention and standby resume', async () => {
  const f = fixture();
  await f.client.start();
  f.network.open();
  f.network.data(JSON.stringify({ ...welcome, transport: 'webrtc' }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'webrtc_answer', providerGen: 1, sdp: 'answer' }),
  );
  await settle();
  expect(f.client.phase).toBe('active');
  f.network.data(
    JSON.stringify({
      type: 'connection',
      reason: 'provider_generation',
      providerGen: 1,
      playbackEpoch: 2,
    }),
  );
  await settle();
  f.network.data(JSON.stringify({ type: 'paused', providerGen: 1 }));
  expect(f.client.phase).toBe('standby');
  f.network.data(JSON.stringify({ type: 'resumed', providerGen: 1 }));
  expect(f.client.phase).toBe('active');
  expect(f.plays.filter((p) => p === 'wake')).toHaveLength(1);
  expect(f.peersClosed).toBe(0);
  expect(f.answers).toEqual(['answer']);
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'power', providerGen: 1, power: 'closed' }),
  );
  expect(f.peersClosed).toBe(1);
  await f.client.finish();
});
test('WebSocket provider recovery accepts reconnecting for next generation before provider_generation arrives', async () => {
  const f = fixture();
  await f.start();
  f.network.data(JSON.stringify({ type: 'connection', reason: 'reconnecting', providerGen: 2 }));
  expect(f.client.phase).toBe('reconnecting');
  expect(f.states.at(-1)).toBe('reconnecting');
  f.network.data(
    JSON.stringify({
      type: 'connection',
      reason: 'provider_generation',
      providerGen: 2,
      playbackEpoch: 2,
    }),
  );
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 2 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.plays.at(-1)).toBe('restored');
  await f.client.finish();
});

test('a provider socket renewal shows reconnecting while microphone frames keep flowing', async () => {
  const f = fixture();
  await f.start();
  const renewal = {
    type: 'transportRenewed',
    providerGen: 1,
    reason: 'go_away',
    droppedInputMs: 0,
  };
  f.network.data(JSON.stringify({ ...renewal, phase: 'started' }));
  expect(f.client.phase).toBe('active');
  expect(callLabel({ phase: f.client.phase, status: f.states.at(-1)! })).toBe(
    'Restoring connection',
  );
  const sent = f.sent.length;
  f.audio.audio({ type: 'mic', samples: new Int16Array(2), segment: 0, position: 0 });
  expect(f.sent.slice(sent)).toHaveLength(1);
  expect(f.sent.at(-1)).toBeInstanceOf(Uint8Array);
  f.network.data(JSON.stringify({ ...renewal, phase: 'completed', droppedInputMs: 1 }));
  expect(callLabel({ phase: f.client.phase, status: f.states.at(-1)! })).toBe('Listening');
  expect(f.plays).toEqual(['ready']);
  await f.client.finish();
});

test('the browser shows that a conversation is being restored without ending startup', async () => {
  const f = fixture();
  await f.client.start();
  f.network.open();
  f.network.data(JSON.stringify(welcome));
  f.network.data(
    JSON.stringify({
      type: 'connection',
      reason: 'restoring_conversation',
      providerGen: 1,
    }),
  );
  await settle();
  expect(f.client.phase).toBe('starting');
  expect(callLabel({ phase: f.client.phase, status: f.states.at(-1)! })).toBe(
    'Restoring conversation',
  );
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.states.at(-1)).toBe('profile-ready');
  await f.client.finish();
});

test('only resumed current speech dismisses the replay warning', async () => {
  const f = fixture();
  await f.client.start();
  f.network.open();
  f.network.data(JSON.stringify(welcome));
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'playback_replay_gap', providerGen: 1 }),
  );
  await settle();
  transcript(f, 'user', 'Still recovering');
  f.time.advance(10_000);
  expect(f.states.at(-1)).toBe('playback_replay_gap');
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.states.at(-1)).toBe('playback_replay_gap');
  transcript(f, 'assistant', 'Old provider', undefined, 0);
  transcript(f, 'assistant', '   ');
  expect(f.states.at(-1)).toBe('playback_replay_gap');
  transcript(f, 'assistant', 'We can continue');
  expect(f.states.at(-1)).toBe('active');
  for (const role of ['user', 'microphone'] as const) {
    f.network.data(
      JSON.stringify({ type: 'connection', reason: 'playback_replay_gap', providerGen: 1 }),
    );
    if (role === 'user') transcript(f, role, 'Continue');
    else f.audio.speech({ speaking: true, probability: 1, time: 0, mode: 'barge-in' });
    expect(f.states.at(-1)).toBe('active');
  }
  await f.client.finish();
});

test('provider expiry during a replay gap stays visible after both timeout and speech', async () => {
  for (const dismissal of ['timeout', 'speech']) {
    const states: CallState[] = [];
    let f!: ReturnType<typeof fixture>;
    createCall(
      (state) => states.push(state),
      (status) => {
        f = fixture(false, false, undefined, undefined, status);
        return f.client;
      },
    );
    await f.start();
    f.network.data(
      JSON.stringify({ type: 'connection', reason: 'playback_replay_gap', providerGen: 1 }),
    );
    expect(states.at(-1)?.status).toBe('playback_replay_gap');
    const warning = 'The voice provider is about to disconnect.';
    f.network.data(
      JSON.stringify({
        type: 'connection',
        reason: 'provider_expiring',
        providerGen: 1,
        message: warning,
      }),
    );
    expect(states.at(-1)?.providerWarning).toBe(warning);
    if (dismissal === 'timeout') f.time.advance(5000);
    else transcript(f, 'user', 'Continue');
    expect(states.at(-1)).toMatchObject({ status: 'active', providerWarning: warning });
    transcript(f, 'assistant', 'Continuing');
    f.time.advance(5000);
    expect(states.at(-1)).toMatchObject({ status: 'active', providerWarning: warning });
    await f.client.finish();
  }
});

test('non-hangup termination still stops capture before its off observation and finish', async () => {
  const f = fixture(false, true);
  await f.start();
  await f.client.finish('error');
  expect(f.captureStops).toBe(1);
  const controls = f.sent
    .filter((d): d is string => typeof d === 'string')
    .map((d) => parseAudioControl(JSON.parse(d)));
  const off = controls.findIndex((c) => c.type === 'diagnostic' && c.microphoneState === 'off');
  expect(off).toBeGreaterThan(0);
  expect(controls[off]).toMatchObject({ time: 0, microphoneReason: 'error' });
  expect(controls.findIndex((c) => c.type === 'finish')).toBeGreaterThan(off);
});

test('initial provider failures beyond the old ceiling remain cancelable and silent', async () => {
  const f = fixture();
  await f.client.start();
  f.network.open();
  f.network.data(JSON.stringify({ ...welcome, transport: 'webrtc' }));
  await settle();
  for (let i = 0; i < 10; i++) {
    f.network.data(
      JSON.stringify({ type: 'connection', reason: 'reconnecting', providerGen: i + 1 }),
    );
    await settle();
  }
  expect(f.client.phase).toBe('reconnecting');
  expect(f.states.at(-1)).toBe('reconnecting');
  await f.client.finish();
  expect(f.client.phase).toBe('idle');
  expect(f.plays).toEqual([]);
  expect(f.time.pending).toBe(0);
});

test('outdated capability rejection before welcome is terminal and silent', async () => {
  const f = fixture();
  await f.client.start();
  f.network.open();
  f.network.data(JSON.stringify({ type: 'connection', reason: 'client_outdated', providerGen: 0 }));
  f.network.closed();
  await settle();
  expect(f.client.phase).toBe('idle');
  expect(f.states.at(-1)).toBe('client_outdated');
  expect(f.plays).toEqual([]);
  expect(f.time.pending).toBe(0);
});

test('established conversation survives four consecutive control socket failures before recovery', async () => {
  const f = fixture();
  await f.start();
  for (let attempt = 0; attempt < 4; attempt++) {
    f.network.closed();
    f.time.advance(4000);
    expect(f.client.phase).toBe('reconnecting');
    expect(f.counts.closes).toBe(0);
  }
  f.network.open();
  f.network.data(JSON.stringify({ ...welcome, clientGen: 2 }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('active');
  await f.client.finish();
  expect(f.time.pending).toBe(0);
});

test('only a nonempty current-generation user transcript confirms local speech', async () => {
  const f = fixture();
  await f.start();
  for (const e of [
    { type: 'transcript', providerGen: 0, role: 'user', text: 'stale' },
    { type: 'transcript', providerGen: 1, role: 'assistant', text: 'answer' },
    { type: 'transcript', providerGen: 1, role: 'user', text: '  ' },
    { type: 'userActivity', providerGen: 1 },
  ])
    f.network.data(JSON.stringify(e));
  await settle();
  expect(f.confirmations).toBe(0);
  f.network.data(
    JSON.stringify({ type: 'transcript', providerGen: 1, role: 'user', text: 'question' }),
  );
  await settle();
  expect(f.confirmations).toBe(1);
  await f.client.finish();
});

test('ending a call sends fresh RTC samples before finish and bounds a stalled stats read', async () => {
  const f = fixture();
  await f.start();
  const finalProgress: PlaybackProgress = {
    ...progress,
    evidence: {
      rtcSamples: true,
      attribution: 'unknown',
      endConfirmed: false,
      deviceKnown: false,
      uninterrupted: false,
    },
  };
  f.finalPosition(Promise.resolve(finalProgress));
  await f.client.finish();
  expect(f.sent.slice(-2)).toEqual([
    JSON.stringify({ type: 'receipt', progress: finalProgress }),
    JSON.stringify({ type: 'finish' }),
  ]);
  const stalled = fixture();
  await stalled.start();
  stalled.finalPosition(new Promise(() => {}));
  const ending = stalled.client.finish();
  stalled.time.advance(100);
  await ending;
  expect(stalled.counts.disconnected).toBe(1);
});

test('leaving keeps the token and sends no finish; hangup clears it and finishes', async () => {
  const f = fixture();
  await f.start();
  expect(f.stored).toEqual(['resume-token']);
  await f.client.leave();
  const controls = f.sent
    .filter((data): data is string => typeof data === 'string')
    .map((s) => JSON.parse(s) as { type: string });
  expect(controls.map((control) => control.type)).toContain('leaving');
  expect(controls.map((control) => control.type)).not.toContain('finish');
  expect(f.stored).toEqual(['resume-token']);
  expect(f.plays).not.toContain('ended');
  expect(f.client.phase).toBe('idle');
  const g = fixture();
  await g.start();
  await g.client.finish();
  expect(g.stored).toEqual(['resume-token', undefined]);
  expect(g.sent.some((data) => typeof data === 'string' && data.includes('"finish"'))).toBe(true);
});

test('a reloaded page resumes with the stored token and no new start', async () => {
  const f = fixture();
  const started = f.client.start(undefined, 'stored-token');
  await started;
  f.network.open();
  expect(JSON.parse(f.sent.at(-1) as string)).toEqual({
    type: 'hello',
    version: 1,
    capabilities: ['rtc', 'resume-only'],
    resumeToken: 'stored-token',
  });
  f.network.data(JSON.stringify({ ...welcome, resumed: true, resumeToken: 'rotated' }));
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('active');
  expect(f.stored).toEqual(['rotated']);
  expect(f.counts.creates).toBe(1);
  await f.client.finish();
});

test('a refused resume clears the stored token', async () => {
  const f = fixture();
  await f.client.start(undefined, 'stale');
  f.network.open();
  f.network.data(
    JSON.stringify({ type: 'connection', reason: 'resume_unavailable', providerGen: 0 }),
  );
  await settle();
  expect(f.client.phase).toBe('idle');
  expect(f.stored.at(-1)).toBeUndefined();
  expect(f.stored.length).toBe(1);
});

test('a second reload before the welcome keeps the token of the call being resumed', async () => {
  const f = fixture();
  await f.client.start(undefined, 'stored-token');
  f.network.open();
  await f.client.leave();
  expect(f.client.phase).toBe('idle');
  expect(f.stored).toEqual([]);
  expect(f.sent.some((data) => typeof data === 'string' && /"(finish|leaving)"/.test(data))).toBe(
    false,
  );
});

test('leaving before the first welcome ends the call like hangup', async () => {
  const f = fixture();
  await f.client.start();
  await f.client.leave();
  expect(f.client.phase).toBe('idle');
  expect(f.stored.at(-1)).toBeUndefined();
});

test('silence safety closure ends capture with one end tone and never reconnects', async () => {
  const f = fixture(false, true);
  await f.start();
  f.network.data(
    JSON.stringify({
      type: 'connection',
      reason: 'idle_warning',
      message: 'Ending soon.',
      providerGen: 1,
    }),
  );
  expect(f.spoken).toEqual(['Ending soon.']);
  f.client.keepCall();
  expect(JSON.parse(f.sent.at(-1) as string)).toMatchObject({ type: 'keep_call', providerGen: 1 });
  f.network.data(JSON.stringify({ type: 'connection', reason: 'silence_timeout', providerGen: 1 }));
  await settle();
  expect(f.client.phase).toBe('idle');
  expect(f.captureStops).toBe(1);
  expect(f.plays).toEqual(['ready', 'standby']);
  expect(f.states.at(-1)).toBe('silence_timeout');
  f.time.advance(30000);
  expect(f.counts.creates).toBe(1);
});

/** A started call whose end tone plays until `over` is called. */
async function soundingCall(phone = false) {
  const f = fixture(false, true);
  if (phone) f.onPhone();
  await f.start();
  let over!: () => void;
  f.deferEndTone(
    new Promise<void>((resolve) => {
      over = resolve;
    }),
  );
  return { ...f, f, over };
}

test('hangup frees the client and the microphone at once, while the end tone and cleanup go on', async () => {
  const { f, over } = await soundingCall();
  const finishing = f.client.finish();
  expect(f.client.phase).toBe('idle');
  expect(f.states.at(-1)).toBe('ended');
  expect(f.captureStops).toBe(1);
  await settle();
  expect(f.plays).toEqual(['ready', 'ended']);
  expect(f.counts.closes).toBe(0);
  expect(f.counts.disconnected).toBe(0);
  expect(f.sent).toContain(JSON.stringify({ type: 'finish' }));
  const off = f.sent.findIndex(
    (data) => typeof data === 'string' && data.includes('"microphoneState":"off"'),
  );
  expect(off).toBeGreaterThan(0);
  expect(f.sent.indexOf(JSON.stringify({ type: 'finish' }))).toBeGreaterThan(off);
  f.networkOnline(false);
  f.time.advance(30000);
  expect(f.counts.creates).toBe(1);
  await f.client.finish();
  expect(f.plays).toEqual(['ready', 'ended']);
  over();
  await finishing;
  expect(f.counts.disconnected).toBe(1);
  expect(f.counts.closes).toBe(1);
});

test('closing the page during the end tone neither leaves the call open nor resumes it', async () => {
  const { f, over } = await soundingCall();
  const finishing = f.client.finish();
  await settle();
  const sent = f.sent.length;
  await f.client.leave();
  expect(f.sent).toHaveLength(sent);
  expect(f.stored.at(-1)).toBeUndefined();
  over();
  await finishing;
  expect(f.counts.closes).toBe(1);
});

test('a new call during the end tone starts at once and leaves the old device to finish', async () => {
  const { f, over } = await soundingCall();
  const finishing = f.client.finish();
  await f.client.start();
  expect(f.client.phase).toBe('starting');
  expect(f.counts.creates).toBe(2);
  expect(f.closed).toEqual([]);
  over();
  await finishing;
  expect(f.closed).toEqual([1]);
  expect(f.client.phase).toBe('starting');
  await f.client.finish();
});

test('on a phone the next call ends the last sound, and its failed close stays out of the way', async () => {
  const { f, over } = await soundingCall(true);
  const finishing = f.client.finish();
  f.fail('close');
  const starting = f.client.start();
  expect(f.closed).toEqual([1]);
  await starting;
  expect(f.counts.creates).toBe(2);
  over();
  await finishing;
  expect(f.states.at(-1)).toBe('starting');
});

test('local detector loading and inference failures visibly end the call instead of leaving Gemini waiting', async () => {
  for (const failure of ['loading', 'inference']) {
    const f = fixture();
    let reject!: () => void;
    if (failure === 'loading')
      f.deferConfigure(
        new Promise<void>((_resolve, fail) => {
          reject = () => fail(new Error('Silero unavailable'));
        }),
      );
    await f.client.start();
    f.network.open();
    f.network.data(
      JSON.stringify({
        ...welcome,
        interruptionSource: 'local',
        detector: { implementation: 'silero' },
      }),
    );
    await settle();
    if (failure === 'loading') reject();
    else f.audio.error();
    await settle();
    expect(f.client.phase).toBe('idle');
    expect(f.states.at(-1)).toBe('error');
    expect(
      f.sent.filter((item) => typeof item === 'string').map((item) => JSON.parse(item) as object),
    ).toContainEqual({ type: 'finish' });
    expect(f.counts.closes).toBe(1);
  }
});

test('reconnect delay is jittered and grows to a bounded interval', () => {
  const { scheduler } = virtualTime();
  const jitter = { ...scheduler, random: () => 0 };
  expect(retryDelay(0, scheduler)).toBe(250);
  expect(retryDelay(0, jitter)).toBe(188);
  expect(retryDelay(1, jitter)).toBe(375);
  expect(retryDelay(100, jitter)).toBe(22500);
  expect(retryDelay(100, scheduler)).toBe(30000);
});

test('call diagnostics observe transport, capture, output and received test words', async () => {
  const f = fixture();
  expect(f.client.audioPaths()).toBeUndefined();
  expect(f.client.resumeAudio()).toBeUndefined();
  await f.start();
  expect(f.client.audioPaths()?.playback).toBe(false);
  await f.client.resumeAudio();
  expect(f.client.audioPaths()?.playback).toBe(true);
  f.audio.health?.();
  const state = {
    time: 23,
    audioState: 'running',
    microphoneState: 'on',
    microphoneReason: 'track_state',
  } as const;
  f.audio.state(state);
  f.audio.state(state);
  f.audio.control?.({
    type: 'media_output',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 1,
    time: 23,
    playing: true,
  });
  f.network.data(
    JSON.stringify({ type: 'transcript', providerGen: 1, role: 'user', text: 'blue lighthouse' }),
  );
  await settle();
  expect(f.health).toBe(3);
  expect(f.output).toEqual([true]);
  expect(f.records).toEqual([
    'transport: websocket',
    'audio context / microphone: running / on / track_state',
    'received words: blue lighthouse',
  ]);
  await f.client.finish();
  f.audio.health?.();
  expect(f.health).toBe(3);
});

test('dialing spans connection setup and stops before the ready cue', async () => {
  const f = fixture();
  await f.client.start();
  expect(f.dialing).toEqual([true]);
  f.network.open();
  f.network.data(JSON.stringify(welcome));
  await settle();
  expect(f.client.phase).toBe('starting');
  expect(f.dialing).toEqual([true]);
  f.network.data(JSON.stringify({ type: 'ready', providerGen: 1 }));
  await settle();
  expect(f.dialing).toEqual([true, false]);
  expect(f.plays).toEqual(['ready']);
  await f.client.finish();
});

test.each(['ended', 'error'])(
  'dialing stops synchronously on %s while connecting',
  async (reason) => {
    const f = fixture();
    await f.client.start();
    const finished = f.client.finish(reason);
    expect(f.dialing).toEqual([true, false]);
    await finished;
    expect(f.client.phase).toBe('idle');
    expect(f.plays).not.toContain('ready');
  },
);

test('a connection setup failure stops dialing without waiting for device close', async () => {
  const f = fixture();
  f.fail('prepare');
  await f.client.start();
  expect(f.dialing).toEqual([true, false]);
  expect(f.client.phase).toBe('idle');
});

test('a failing tone while the provider closes, wakes or resumes ends the call as an error', async () => {
  const power = (f: ReturnType<typeof fixture>, state: string) =>
    f.network.data(
      JSON.stringify({ type: 'connection', reason: 'power', power: state, providerGen: 1 }),
    );
  for (const [first, second] of [
    ['standby', undefined],
    ['waking', undefined],
    ['closed', 'active'],
  ] as const) {
    const f = fixture();
    await f.start();
    f.fail('play');
    power(f, first);
    if (second) power(f, second);
    await settle();
    expect(f.client.phase).toBe('idle');
  }
});

async function workingCall() {
  const f = fixture(false, false, undefined, { connected: true, playTone: false });
  await f.start();
  const send = (message: object) => f.network.data(JSON.stringify(message));
  return { ...f, send, work: (active: boolean) => send({ type: 'work', active }) };
}

test('a work signal plays the tone after the delay and its result ends it', async () => {
  const f = await workingCall();
  f.work(true);
  f.time.advance(1999);
  expect(f.working.played).toBe(0);
  f.time.advance(1);
  expect(f.working).toEqual({ played: 1, cut: 0 });
  f.work(false);
  expect(f.working.cut).toBe(1);
  f.time.advance(60_000);
  expect(f.working.played).toBe(1);
  await f.client.finish();
});

test('caller speech, voice output and standby keep the working tone silent', async () => {
  const f = await workingCall();
  f.work(true);
  f.audio.speech({ speaking: true, mode: 'barge-in', probability: 1, time: 0 });
  f.time.advance(10_000);
  f.audio.speech({ speaking: false, mode: 'barge-in', probability: 0, time: 1 });
  f.audio.control!({
    type: 'media_output',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 1,
    time: 0,
    playing: true,
  });
  f.time.advance(10_000);
  f.send({ type: 'connection', reason: 'power', power: 'standby', providerGen: 1 });
  f.audio.control!({
    type: 'media_output',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 1,
    time: 1,
    playing: false,
  });
  f.time.advance(10_000);
  expect(f.working.played).toBe(0);
  await f.client.finish();
});

test.each([
  { type: 'connection', reason: 'power', power: 'standby', providerGen: 1 },
  { type: 'connection', reason: 'reconnecting', providerGen: 1 },
  { type: 'transportRenewed', phase: 'started', reason: 'go_away', providerGen: 1 },
])('a sounding tone is cut when the call stops listening: $type $reason', async (message) => {
  const f = await workingCall();
  f.work(true);
  f.time.advance(2000);
  f.send(message);
  await settle();
  expect(f.working).toEqual({ played: 1, cut: 1 });
  f.time.advance(30_000);
  expect(f.working.played).toBe(1);
  await f.client.finish();
});

test.each(['lost connection', 'hang-up'])('a %s ends the working tone', async (kind) => {
  const f = await workingCall();
  f.work(true);
  f.time.advance(2000);
  if (kind === 'hang-up') await f.client.finish();
  else f.network.closed();
  f.time.advance(60_000);
  expect(f.working).toEqual({ played: 1, cut: 1 });
  await f.client.finish();
});
