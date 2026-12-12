import { expect, test } from 'bun:test';
import { GeminiLive } from '@ovh/live';
import { effectiveConfig, profileText } from '@ovh/core';
import type { AudioPacket, LiveConnect, LiveEvent, LiveSocketEvents } from '@ovh/core/contracts';
import { GeminiInput } from '../../packages/live/src/gemini-media';
import { GeminiBudget } from '../../packages/live/src/gemini-budget';
import { configuredLive, resolvedLive } from '../live/configured-adapter';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { virtualTime } from './time';
import { harness } from './helpers';

const input: LiveConnect = {
  instructions: profileText('Sprich Deutsch.'),
  history: [],
  providerGen: 1,
  model: 'gemini-4-live',
  voice: 'Kore',
};
function fixture() {
  const time = virtualTime();
  const connections: { events: LiveSocketEvents; sent: object[]; closes: number }[] = [];
  let congested = false;
  const factory = {
    open(events: LiveSocketEvents) {
      const connection = { events, sent: [] as object[], closes: 0 };
      connections.push(connection);
      return {
        send(data: string) {
          if (congested) return false;
          connection.sent.push(JSON.parse(data) as object);
          return true;
        },
        close() {
          connection.closes++;
        },
      };
    },
  };
  const live = new GeminiLive(factory, time.scheduler);
  const events: LiveEvent[] = [];
  live.subscribe((e) => events.push(e));
  const receive = (value: object) => connections.at(-1)!.events.message(JSON.stringify(value));
  const ready = () => {
    connections.at(-1)!.events.open();
    receive({ setupComplete: {} });
  };
  const start = () => {
    live.connect(input);
    ready();
  };
  return {
    time,
    connections,
    factory,
    live,
    events,
    receive,
    ready,
    start,
    congest() {
      congested = true;
    },
  };
}
function packet(samples = new Int16Array(480), providerGen = 1): AudioPacket {
  return {
    header: {
      version: 1,
      clientGen: 1,
      providerGen,
      playbackEpoch: 0,
      segment: 0,
      position: 0,
      sampleRate: 24000,
      samples: samples.length,
    },
    samples,
  };
}

test('Gemini sends only trusted setup, streams converted input and splits PCM output', () => {
  const s = fixture();
  expect(s.live.sendAudio(packet())).toBe(false);
  s.start();
  expect(s.connections[0]!.sent[0]).toEqual({
    setup: {
      model: 'models/gemini-4-live',
      systemInstruction: { parts: [{ text: 'Sprich Deutsch.' }] },
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
        automaticActivityDetection: {
          startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
          endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
          prefixPaddingMs: 100,
          silenceDurationMs: 300,
        },
      },
    },
  });
  expect(s.live.sendAudio(packet(undefined, 2))).toBe(false);
  expect(s.live.sendAudio(packet())).toBe(true);
  const message = s.connections[0]!.sent[1] as {
    realtimeInput: { audio: { data: string; mimeType: string } };
  };
  expect(message.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
  expect(atob(message.realtimeInput.audio.data)).toHaveLength(640);
  s.receive({
    serverContent: {
      inputTranscription: { text: 'Hallo' },
      outputTranscription: { text: 'Guten Tag' },
      modelTurn: {
        parts: [
          { inlineData: { mimeType: 'audio/pcm;rate=24000', data: btoa('\0'.repeat(48002)) } },
        ],
      },
    },
  });
  expect(
    s.events.filter((e) => e.type === 'audio').map((e) => [e.position, atob(e.audio).length]),
  ).toEqual([
    [0, 48000],
    [24000, 2],
  ]);
  expect(s.events.filter((e) => e.type === 'transcript')).toEqual([
    { type: 'transcript', providerGen: 1, role: 'user', text: 'Hallo' },
    {
      type: 'transcript',
      providerGen: 1,
      role: 'assistant',
      text: 'Guten Tag',
      responseId: 'gemini_1_0',
    },
  ]);
  s.receive({
    serverContent: {
      interrupted: true,
      turnComplete: true,
      modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm', data: btoa('\0\0') } }] },
    },
  });
  expect(s.events.slice(-3).map((e) => e.type)).toEqual([
    'outputInterrupted',
    'outputTurn',
    'outputEnded',
  ]);
  s.receive({ serverContent: { outputTranscription: { text: 'Neu' } } });
  expect(s.events.at(-1)).toMatchObject({ responseId: 'gemini_1_1' });
  s.live.reportPlayed({} as never);
  s.live.cancelResponse();
  expect(() => s.live.inject(profileText('context'), 'silent')).toThrow('no context injection');
  expect(() => s.live.submitToolResult('call', {} as never)).toThrow('no tools');
  s.live.close();
  expect(s.live.sendAudio(packet())).toBe(false);
});

test('streaming resampling keeps duration, polarity and carry across packet boundaries', () => {
  const one = new GeminiInput(),
    split = new GeminiInput();
  const samples = new Int16Array([-3000, 0, 3000, -32768, -32768, -32768]);
  expect(split.convert(samples.slice(0, 1))).toBe('');
  const first = split.convert(samples.slice(1, 4));
  const second = split.convert(samples.slice(4));
  expect(atob(first) + atob(second)).toBe(atob(one.convert(samples)));
  const raw = atob(first);
  const view = new DataView(Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer);
  expect([view.getInt16(0, true), view.getInt16(2, true)]).toEqual([-2000, 2000]);
});

test('cost accounting prices modalities, history on every report, thoughts and missing details conservatively', () => {
  const time = virtualTime();
  const limits: string[] = [];
  const budget = new GeminiBudget(time.scheduler);
  budget.subscribe((r) => limits.push(r));
  budget.start();
  const usage = {
    promptTokenCount: 100000,
    responseTokenCount: 10000,
    promptTokensDetails: [
      { modality: 'TEXT', tokenCount: 10000 },
      { modality: 'AUDIO', tokenCount: 90000 },
    ],
    responseTokensDetails: [
      { modality: 'TEXT', tokenCount: 1000 },
      { modality: 'AUDIO', tokenCount: 9000 },
    ],
  };
  expect(budget.usage(usage)['estimatedUsd']).toBeCloseTo(0.39);
  budget.check();
  expect(budget.usage(usage)['estimatedUsd']).toBeCloseTo(0.78);
  expect(
    budget.usage({
      promptTokenCount: 10000,
      responseTokenCount: 10000,
      thoughtsTokenCount: 1000,
      totalTokenCount: 22000,
    })['estimatedUsd'],
  ).toBeCloseTo(0.954);
  expect(budget.usage({ totalTokenCount: 10000 })['estimatedUsd']).toBeCloseTo(1.074);
  budget.check();
  budget.check();
  expect(limits).toEqual(['cost_limit']);
  expect(budget.start()).toBe(false);
  time.advance(600000);
  expect(limits).toEqual(['cost_limit', 'cost_limit']);
});

test('time and dollar limits survive socket replacement, block audio and prevent another socket', () => {
  for (const reason of ['time_limit', 'cost_limit'] as const) {
    const s = fixture();
    s.start();
    s.time.advance(300000);
    s.live.close('renewal');
    s.live.connect({ ...input, providerGen: 2 });
    s.ready();
    if (reason === 'time_limit') s.time.advance(300000);
    else s.receive({ usageMetadata: { responseTokenCount: 100000 } });
    expect(s.events).toContainEqual({ type: 'sessionLimit', providerGen: 2, reason });
    expect(s.live.sendAudio(packet(undefined, 2))).toBe(false);
    expect(s.connections[1]!.closes).toBe(1);
    s.live.connect({ ...input, providerGen: 3 });
    expect(s.connections).toHaveLength(2);
    expect(s.events.at(-1)).toMatchObject({ type: 'sessionLimit', providerGen: 3, reason });
  }
});

test('Gemini rejects tools and other models, ignores stale socket callbacks and reports transport failures', () => {
  const s = fixture();
  expect(() => s.live.connect({ ...input, model: 'other' })).toThrow();
  expect(() => s.live.connect({ ...input, voice: '' })).toThrow();
  expect(() =>
    s.live.connect({ ...input, tools: [{ name: 'effect', description: '', parameters: {} }] }),
  ).toThrow('no');
  s.start();
  const old = s.connections[0]!.events;
  s.live.connect({ ...input, providerGen: 2 });
  s.ready();
  const count = s.events.length;
  old.open();
  old.message('{}');
  old.closed();
  old.error();
  expect(s.events).toHaveLength(count);
  s.connections[1]!.events.message('invalid json');
  expect(s.events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_provider_event' });
  s.receive({ error: { message: 'do not expose provider details' } });
  expect(s.events.at(-1)).toMatchObject({
    type: 'error',
    code: 'provider_error',
    message: 'provider_error',
  });
  s.receive({
    serverContent: {
      modelTurn: {
        parts: [{ inlineData: { mimeType: 'audio/pcm', data: btoa('x') } }, { text: 'ignored' }],
      },
    },
  });
  expect(s.events.at(-1)).toMatchObject({ type: 'error', code: 'invalid_provider_event' });
  s.congest();
  expect(s.live.sendAudio(packet(undefined, 2))).toBe(false);
  s.connections[1]!.events.error();
  expect(s.events.at(-1)).toMatchObject({ code: 'transport_error' });
  s.connections[1]!.events.closed();
  expect(s.events.at(-1)).toMatchObject({ type: 'closed', reason: 'transport_closed' });
  s.live.close();
});

test('relay clears the playback epoch on provider interruption and ends a limited session without retry', () => {
  const s = fixture();
  const { store } = harness(undefined, s.time.clock),
    id = store.resume('/test').id;
  const config = effectiveConfig(
    [
      {
        name: 'gemini',
        value: {
          config_version: 1,
          profile: {
            model: input.model,
            voice: input.voice,
            prompt: input.instructions,
            live: { adapter: 'gemini-live' },
          },
        },
      },
    ],
    false,
  );
  expect(config.values.profile.live?.transport).toBe('websocket');
  const selected = configuredLive(config.values, s.factory);
  expect(selected.capabilities.toolMode).toBe('none');
  expect(() =>
    configuredLive({
      ...config.values,
      profile: { ...config.values.profile, live: { adapter: 'gemini-live', transport: 'webrtc' } },
    }),
  ).toThrow('websocket');
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live: s.live,
    lease: new LastClient(),
    profile: config.values.profile,
    resolved: resolvedLive(config.values.profile),
    input: () => input,
    scheduler: s.time.scheduler,
    digest: { hash: (t) => t },
    token: () => 'token',
  });
  const sent: string[] = [];
  let closed = 0;
  const link = {
    send: (data: string | Uint8Array) => {
      if (typeof data === 'string') sent.push(data);
      return true;
    },
    close() {
      closed++;
    },
  };
  try {
    relay.attach(link);
    relay.receive(link, JSON.stringify({ type: 'hello', version: 1, newStart: true }));
    s.ready();
    const epoch = store.snapshot(id).session.playbackEpoch;
    s.receive({ serverContent: { interrupted: true } });
    expect(store.snapshot(id).session.playbackEpoch).toBe(epoch + 1);
    expect(sent.map((v) => JSON.parse(v) as object)).toContainEqual({
      type: 'connection',
      reason: 'provider_generation',
      providerGen: 1,
      playbackEpoch: epoch + 1,
    });
    // Periodic state refresh must not inject into this speech-only provider.
    s.time.advance(61000);
    expect(s.connections[0]!.sent).toHaveLength(1);
    s.receive({ usageMetadata: { promptTokenCount: 400000 } });
    expect(relay.callActive).toBe(false);
    expect(closed).toBe(1);
    s.time.advance(10000);
    expect(s.connections).toHaveLength(1);
    expect(store.events(0).some((e) => e.type === 'live.sessionLimit')).toBe(true);
  } finally {
    relay.close();
    store.close();
  }
});

test('Gemini defaults resolve only its own environment key, with explicit references preserved', async () => {
  const { profileSecrets } = await import('../../packages/server/src/bootstrap/secrets');
  const { secretSlots } = await import('../../packages/server/src/bootstrap/secret-settings');
  const profile = effectiveConfig(
    [
      {
        name: 'gemini',
        value: { config_version: 1, profile: { live: { adapter: 'gemini-live' } } },
      },
    ],
    false,
  ).values.profile;
  const reads: string[] = [];
  const options = {
    home: '.',
    registry: new Map([
      [
        'env',
        {
          get(name: string) {
            reads.push(name);
            return Promise.resolve('fixture');
          },
          set() {
            return Promise.resolve();
          },
        },
      ],
    ]),
  };
  expect(await profileSecrets(profile, options).key()).toBe('fixture');
  expect(reads).toEqual(['GEMINI_API_KEY']);
  expect(secretSlots(profile, options).get('api_key')!.name).toBe('GEMINI_API_KEY');
  await profileSecrets({ ...profile, api_key: 'env:EXPLICIT_GEMINI' }, options).key();
  expect(reads).toEqual(['GEMINI_API_KEY', 'EXPLICIT_GEMINI']);
});

test('local Gemini detection sends bounded speech prefix and client boundaries, provider mode ignores them', () => {
  const s = fixture();
  s.live.activity(true);
  s.live.connect({ ...input, interruptionSource: 'local', prefixPaddingMs: 2000 });
  s.ready();
  expect(s.connections[0]!.sent[0]).toMatchObject({
    setup: {
      realtimeInputConfig: {
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
        automaticActivityDetection: { disabled: true },
      },
    },
  });
  for (let i = 0; i < 20; i++) s.live.sendAudio(packet(new Int16Array(480).fill(100)));
  expect(s.connections[0]!.sent).toHaveLength(1);
  s.live.activity(false);
  s.live.activity(true);
  s.live.activity(true);
  expect(s.connections[0]!.sent[1]).toEqual({ realtimeInput: { activityStart: {} } });
  const prefix = s.connections[0]!.sent[2] as { realtimeInput: { audio: { data: string } } };
  expect(atob(prefix.realtimeInput.audio.data)).toHaveLength(6400);
  s.live.sendAudio(packet());
  s.live.activity(false);
  expect(s.connections[0]!.sent.at(-1)).toEqual({ realtimeInput: { activityEnd: {} } });
  s.live.activity(true); // empty prefix is not resent
  expect(s.connections[0]!.sent.at(-1)).toEqual({ realtimeInput: { activityStart: {} } });
  s.live.close();
  s.start();
  const before = s.connections[1]!.sent.length;
  s.live.activity(true);
  s.live.activity(false);
  expect(s.connections[1]!.sent).toHaveLength(before);
  s.live.close();
});

test('provider detection values are independent and completed turn spans cover all output fragments', () => {
  const s = fixture();
  s.live.connect({
    ...input,
    startSensitivity: 'high',
    endSensitivity: 'low',
    prefixPaddingMs: 200,
    silenceDurationMs: 500,
  });
  s.ready();
  expect(s.connections[0]!.sent[0]).toMatchObject({
    setup: {
      realtimeInputConfig: {
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
        automaticActivityDetection: {
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
          prefixPaddingMs: 200,
          silenceDurationMs: 500,
        },
      },
    },
  });
  for (const text of ['Eine ', 'lange ', 'Antwort.'])
    s.receive({
      serverContent: {
        outputTranscription: { text },
        modelTurn: {
          parts: [{ inlineData: { mimeType: 'audio/pcm', data: btoa('\0'.repeat(480)) } }],
        },
      },
    });
  s.receive({ serverContent: { generationComplete: true } });
  expect(s.events.filter((e) => e.type === 'outputTurn')).toHaveLength(0);
  s.receive({ serverContent: { turnComplete: true } });
  expect(s.events.filter((e) => e.type === 'outputTurn')).toEqual([
    {
      type: 'outputTurn',
      providerGen: 1,
      responseId: 'gemini_1_0',
      startPosition: 0,
      endPosition: 720,
      interrupted: false,
    },
  ]);
  s.live.close();
});

test('Gemini local defaults really use LOW Silero sensitivity and preserve explicit choices', async () => {
  const { welcomeFrame } = await import('../../packages/server/src/ingress/relay-output');
  const { store, db } = harness();
  const session = store.create('/test');
  const profile = effectiveConfig([], false).values.profile;
  profile.prompt = 'Fixture prompt';
  profile.live = { adapter: 'gemini-live', transport: 'websocket', interruptionSource: 'local' };
  const welcome = () =>
    welcomeFrame(session, { profile, resolved: resolvedLive(profile) }, 'token', false);
  expect(welcome().detector.startThreshold).toBe(0.8);
  profile.live.startSensitivity = 'high';
  expect(welcome().detector.startThreshold).toBe(0.65);
  profile.live = { adapter: 'gpt-live' };
  profile.model = 'gpt-live-1.1';
  profile.voice = 'nuri';
  profile.dispatcher_model = 'fixture';
  profile.detector = { implementation: 'silero', startThreshold: 0.9 };
  expect(welcome().detector.startThreshold).toBe(0.9);
  db.close();
});

test('local speech ends on microphone pause, client loss and provider shutdown', () => {
  for (const cause of ['paused', 'off', 'detach', 'finish'] as const) {
    const s = fixture();
    const h = harness(undefined, s.time.clock),
      id = h.store.create('/test').id;
    const profile = effectiveConfig([], false).values.profile;
    profile.prompt = 'Fixture prompt';
    profile.live = { adapter: 'gemini-live', transport: 'websocket', interruptionSource: 'local' };
    const relay = new VoiceRelay({
      store: h.store,
      sessionId: id,
      live: s.live,
      lease: new LastClient(),
      profile,
      resolved: resolvedLive(profile),
      input: () => input,
      scheduler: s.time.scheduler,
      digest: { hash: (text) => text },
      token: () => 'token',
    });
    const link = { send: () => true, close() {} };
    try {
      relay.attach(link);
      relay.receive(link, JSON.stringify({ type: 'hello', version: 1, newStart: true }));
      s.ready();
      const state = h.store.snapshot(id).session;
      const generations = {
        clientGen: state.clientGen,
        providerGen: state.providerGen,
        playbackEpoch: state.playbackEpoch,
      };
      relay.receive(
        link,
        JSON.stringify({
          type: 'activity',
          ...generations,
          speaking: true,
          probability: 1,
          time: 0,
        }),
      );
      expect(s.connections[0]!.sent.at(-1)).toEqual({ realtimeInput: { activityStart: {} } });
      // A healthy microphone diagnostic must not end speech.
      relay.receive(
        link,
        JSON.stringify({ type: 'diagnostic', ...generations, time: 1, microphoneState: 'on' }),
      );
      expect(s.connections[0]!.sent.at(-1)).toEqual({ realtimeInput: { activityStart: {} } });
      if (cause === 'detach') relay.detach(link);
      else if (cause === 'finish') relay.receive(link, JSON.stringify({ type: 'finish' }));
      else
        relay.receive(
          link,
          JSON.stringify({ type: 'diagnostic', ...generations, time: 2, microphoneState: cause }),
        );
      expect(s.connections[0]!.sent.at(-1)).toEqual({ realtimeInput: { activityEnd: {} } });
    } finally {
      relay.close();
      h.store.close();
    }
  }
});
