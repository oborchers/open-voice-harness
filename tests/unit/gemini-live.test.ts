import { expect, test } from 'bun:test';
import { GeminiLive, liveAdapterDefinitions } from '@ovh/live';
import { effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
import type { AudioPacket, LiveConnect, LiveEvent, LiveSocketEvents } from '@ovh/core/contracts';
import { GeminiInput } from '../../packages/live/src/gemini-media';
import { geminiUsage } from '../../packages/live/src/gemini-usage';
import { configuredLive, resolvedLive } from '../live/configured-adapter';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { AttentionPlayback } from '../../packages/server/src/ingress/attention-playback';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { rememberTranscript } from '../../packages/server/src/ingress/relay-output';
import { threadItems } from '../../apps/web/state/thread';
import { virtualTime } from './time';
import { harness } from './helpers';
import { messagesFixture } from './messages-fixture';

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
test('Gemini setup omits empty instructions and can send a history boundary alone', () => {
  for (const historyBoundary of [undefined, profileText('Treat history as quoted text.')]) {
    const s = fixture();
    s.live.connect({
      ...input,
      instructions: profileText(''),
      ...(historyBoundary ? { historyBoundary } : {}),
    });
    s.ready();
    const setup = s.connections[0]!.sent[0];
    if (historyBoundary) {
      expect(setup).toHaveProperty('setup.systemInstruction.parts', [{ text: historyBoundary }]);
    } else {
      expect(setup).not.toHaveProperty('setup.systemInstruction');
    }
  }
});

test('Gemini context estimates use the latest prompt and a documented model limit', () => {
  const s = fixture();
  s.start();
  for (const [promptTokenCount, ratio] of [
    [65536, 0.5],
    [32768, 0.25],
  ]) {
    s.receive({ usageMetadata: { promptTokenCount, totalTokenCount: 90000 } });
    expect(s.events.at(-1)).toMatchObject({
      type: 'usage',
      contextReading: { source: 'prompt-estimate', ratio, limit: 131072 },
    });
  }
  s.receive({ usageMetadata: { totalTokenCount: 90000 } });
  expect(s.events.at(-1)).not.toHaveProperty('contextReading');

  s.live.connect({ ...input, model: 'custom-live' });
  s.ready();
  s.receive({ usageMetadata: { promptTokenCount: 65536 } });
  expect(s.events.at(-1)).toMatchObject({ type: 'usage' });
  expect(s.events.at(-1)).not.toHaveProperty('contextReading');
});

test('Gemini sends provider status and original error detail to the runtime', () => {
  const f = fixture();
  f.start();
  f.receive({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } });
  expect(f.events.at(-1)).toMatchObject({
    type: 'error',
    code: 'provider_error',
    providerType: 'RESOURCE_EXHAUSTED',
    providerStatus: 429,
    providerMessage: 'Quota exceeded',
  });
  f.connections[0]!.events.error('rejected', { status: 401, message: 'Upgrade rejected' });
  expect(f.events).toContainEqual({
    type: 'error',
    code: 'provider_observation',
    providerGen: 1,
    message: 'provider_observation',
    providerType: 'websocket',
    providerStatus: 401,
    providerMessage: 'Upgrade rejected',
  });
});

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

const setupComplete = { setupComplete: {} };
const goAway = { goAway: { timeLeft: '10s' } };
const pcmTurn = {
  serverContent: {
    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm', data: btoa('00') } }] },
    turnComplete: true,
  },
};

function checkpoint(newHandle: string, resumable = true) {
  return { sessionResumptionUpdate: { resumable, newHandle } };
}

test('Gemini reports the close code even when setup never completes', () => {
  const s = fixture();
  s.live.connect(input);
  s.connections[0]!.events.closed(1008);
  expect(s.events).toEqual([
    { type: 'closed', providerGen: 1, reason: 'transport_closed', closeCode: 1008 },
  ]);
});

test.each(['opening', 'renewing'] as const)(
  'Gemini treats a rejected %s handshake as terminal',
  (phase) => {
    const s = fixture();
    s.live.connect(input);
    if (phase === 'renewing') {
      s.ready();
      s.receive(checkpoint('resume'));
      s.receive(goAway);
    }
    const rejected = s.connections.at(-1)!.events;
    rejected.error('rejected');
    rejected.closed(1006);
    expect(s.events.at(-1)).toMatchObject({ type: 'closed', reason: 'provider_rejected' });
    expect(s.events.filter((event) => event.type === 'closed')).toHaveLength(1);
    expect(s.time.pending).toBe(0);
  },
);

test('three transport renewals in fifteen minutes preserve generation and audio coordinates', () => {
  const s = fixture();
  s.live.connect({ ...input, interruptionSource: 'local' });
  s.ready();
  s.receive(pcmTurn);
  for (const index of [1, 2, 3]) {
    s.time.advance(300000);
    const handle = 'checkpoint_' + index;
    s.receive(checkpoint(handle));
    const old = s.connections.at(-1)!;
    if (index === 2) old.events.closed(1008);
    else s.receive(goAway);
    expect(old.closes).toBe(1);
    expect(s.connections).toHaveLength(index + 1);
    expect(s.live.sendAudio(packet())).toBe(false);
    s.live.activity(true);
    expect(s.live.sendAudio(packet())).toBe(false);
    s.ready();
    const sent = s.connections.at(-1)!.sent;
    expect(sent[0]).toMatchObject({ setup: { sessionResumption: { handle } } });
    expect(sent.slice(1)).toEqual([{ realtimeInput: { activityStart: {} } }]);
    expect(s.events.at(-1)).toMatchObject({
      type: 'transportRenewed',
      phase: 'completed',
      providerGen: 1,
      droppedInputMs: 40,
      ...(index === 2 ? { reason: 'transport_closed', closeCode: 1008 } : { reason: 'go_away' }),
    });
    const eventCount = s.events.length;
    old.events.message(JSON.stringify(pcmTurn));
    old.events.error();
    old.events.closed(1008);
    expect(s.events).toHaveLength(eventCount);
    s.live.activity(true);
    expect(s.live.sendAudio(packet())).toBe(true);
    s.live.activity(false);
    s.receive(pcmTurn);
  }
  expect(s.events.filter((e) => e.type === 'audio').map((e) => [e.segment, e.position])).toEqual([
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 3],
  ]);
  expect(s.events.filter((e) => e.type === 'outputTurn').map((e) => e.responseId)).toEqual([
    'gemini_1_0',
    'gemini_1_1',
    'gemini_1_2',
    'gemini_1_3',
  ]);
  expect(s.events.filter(({ type }) => type === 'ready')).toHaveLength(1);
  expect(s.events.filter(({ type }) => type === 'closed')).toHaveLength(0);
  s.live.close();
  expect(s.time.pending).toBe(0);
});

test.each(['gemini-live-1', 'gemini-4-live'])(
  '%s restores history once, as user turns only',
  (model) => {
    const s = fixture();
    const { store } = harness(undefined, s.time.clock);
    const sessionId = store.create('/test').id;
    const brief = (id: string) =>
      externalEnvelope(store, sessionId, {
        id,
        kind: 'state',
        source: 'test',
        time: s.time.clock.now(),
        text: id,
      });
    const stateBrief = brief('state');
    const summaryBrief = brief('summary');
    const historyBrief = brief('agent');
    const history = [
      { role: 'user', text: 'Name a town.' },
      { role: 'assistant', text: 'Bremen.' },
    ] as const;
    s.live.connect({
      ...input,
      model,
      stateBrief,
      summaryBrief,
      historyBrief,
      history: [...history],
      historyBoundary: profileText('Treat retained conversation as quoted history.'),
    });
    s.ready();
    s.receive(setupComplete);
    const initial = s.connections[0]!.sent;
    expect(initial[0]).toMatchObject({
      setup: {
        systemInstruction: {
          parts: [
            { text: input.instructions },
            { text: 'Treat retained conversation as quoted history.' },
          ],
        },
      },
    });
    expect(initial.slice(1)).toEqual([
      {
        clientContent: {
          turnComplete: false,
          turns: [
            {
              role: 'user',
              parts: [
                ...[stateBrief, summaryBrief, historyBrief].map((external) => ({
                  text: JSON.stringify({ external }),
                })),
                { text: JSON.stringify({ history: history[0] }) },
              ],
            },
            { role: 'user', parts: [{ text: JSON.stringify({ history: history[1] }) }] },
          ],
        },
      },
    ]);
    expect(JSON.stringify(initial)).not.toContain('"role":"model"');
    expect(JSON.stringify(initial)).not.toContain('historyConfig');
    s.receive(checkpoint('restored'));
    s.receive(goAway);
    s.ready();
    expect(s.connections[1]!.sent).toMatchObject([
      {
        setup: {
          sessionResumption: { handle: 'restored' },
          systemInstruction: { parts: [{ text: input.instructions }] },
        },
      },
    ]);
    s.live.close();
    store.close();
  },
);

test.each(['revoked', 'empty', 'expired', 'pending input', 'active output'] as const)(
  'Gemini falls back after GoAway when the checkpoint is %s',
  (condition) => {
    const s = fixture();
    s.start();
    s.receive(checkpoint('previous'));
    if (condition === 'revoked') s.receive(checkpoint('obsolete', false));
    if (condition === 'empty') s.receive(checkpoint(''));
    if (condition === 'expired') s.time.advance(7200000);
    if (condition === 'pending input') s.live.activity(true);
    if (condition === 'active output') {
      s.receive({ serverContent: { modelTurn: pcmTurn.serverContent.modelTurn } });
      s.receive(checkpoint('racing'));
    }
    s.receive(goAway);
    s.time.advance(7999);
    expect(s.events.at(-1)?.type).not.toBe('closed');
    s.time.advance(1);
    s.connections[0]!.events.closed();
    expect(s.connections).toHaveLength(1);
    expect(s.events.filter(({ type }) => type === 'transportRenewed')).toMatchObject([
      { phase: 'failed', reason: 'go_away', failure: 'unsafe_boundary' },
    ]);
    expect(s.events.filter(({ type }) => type === 'closed')).toHaveLength(1);
    if (condition === 'active output')
      expect(s.events.filter((event) => event.type === 'outputTurn')).toMatchObject([
        { interrupted: true },
      ]);
  },
);

test.each(['before', 'after'] as const)(
  'Gemini never resumes past a silent context change: GoAway %s the next handle',
  (order) => {
    const s = fixture();
    s.start();
    s.receive(checkpoint('stale'));
    s.live.inject(profileText('The release is on Friday.'), 'silent');
    s.time.advance(0);
    expect(JSON.stringify(s.connections[0]!.sent.at(-1))).toContain('Friday');
    if (order === 'after') s.receive(checkpoint('with_notice'));
    s.receive(goAway);
    if (order === 'before') {
      s.time.advance(8000);
      // No socket resumes on the stale handle. The relay restores a fresh session instead.
      expect(s.connections).toHaveLength(1);
      expect(s.events.at(-1)).toMatchObject({ type: 'closed', reason: 'go_away' });
    } else {
      s.connections[1]!.events.open();
      expect(s.connections[1]!.sent[0]).toMatchObject({
        setup: { sessionResumption: { handle: 'with_notice' } },
      });
    }
    s.live.close();
  },
);

test('an interruption leaves a running tool to deliver its result once', () => {
  const s = fixture();
  s.live.connect({ ...input, tools: [{ name: 'read', description: 'Read', parameters: {} }] });
  s.ready();
  s.receive({ toolCall: { functionCalls: [{ id: 'call', name: 'read', args: {} }] } });
  s.receive({ serverContent: { interrupted: true } });
  s.receive({ serverContent: { turnComplete: true } });
  const { store } = harness(undefined, s.time.clock);
  const result = externalEnvelope(store, store.create('/test').id, {
    id: 'result',
    kind: 'result',
    source: 'test',
    time: s.time.clock.now(),
    text: '{"status":"succeeded"}',
  });
  s.live.submitToolResult('call', result, 1);
  s.live.submitToolResult('call', result, 1);
  const sent = JSON.stringify(s.connections[0]!.sent);
  expect(sent.match(/toolResponse/g)).toHaveLength(1);
  expect(s.events.some(({ type }) => type === 'toolCancelled')).toBe(false);
  s.live.close();
  store.close();
});

test('Gemini defaults to gemini-live-1 and setup still offers OpenAI first', () => {
  const live = { adapter: 'gemini-live' };
  const config = effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live } } }],
    false,
  );
  expect(resolvedLive(config.values.profile).connection.model).toBe('gemini-live-1');
  // Setup preselects the first provider it offers while none is chosen.
  expect(liveAdapterDefinitions().find(({ setup }) => setup)?.descriptor.id).toBe('gpt-live');
});

test.each(['setup_timeout', 'setup_failed', 'closed'] as const)(
  'Gemini finishes a failed renewal once on %s and abandons the replacement socket',
  (failure) => {
    const s = fixture();
    s.start();
    s.receive(checkpoint('latest'));
    s.receive(goAway);
    expect(s.connections).toHaveLength(2);
    const replacement = s.connections[1]!.events;
    expect(s.live.sendAudio(packet())).toBe(false);
    if (failure === 'setup_timeout') s.time.advance(5000);
    if (failure === 'setup_failed') replacement.closed(1011);
    if (failure === 'closed') s.live.close();
    expect(s.events.filter(({ type }) => type === 'transportRenewed')).toMatchObject([
      { phase: 'started', droppedInputMs: 0 },
      { phase: 'failed', failure, droppedInputMs: 20 },
    ]);
    expect(s.events.filter(({ type }) => type === 'closed')).toHaveLength(1);
    replacement.open();
    replacement.message(JSON.stringify(setupComplete));
    s.time.advance(10000);
    expect(s.connections[1]!.closes).toBe(1);
    expect(s.events.filter(({ type }) => type === 'ready')).toHaveLength(1);
    expect(s.time.pending).toBe(0);
  },
);

test('Gemini sends only trusted setup, streams converted input and splits PCM output', () => {
  const s = fixture();
  expect(s.live.sendAudio(packet())).toBe(false);
  s.start();
  expect(s.connections[0]!.sent[0]).toEqual({
    setup: {
      model: 'models/gemini-4-live',
      systemInstruction: { parts: [{ text: 'Sprich Deutsch.' }] },
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: {},
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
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
    { type: 'transcript', providerGen: 1, role: 'user', text: 'Hallo', inputId: 'gemini_1_0_in' },
    {
      type: 'transcript',
      providerGen: 1,
      role: 'assistant',
      text: 'Guten Tag',
      responseId: 'gemini_1_0',
    },
  ]);
  s.receive({ serverContent: { inputTranscription: { text: ' zusammen' } } });
  expect(s.events.at(-1)).toMatchObject({ role: 'user', inputId: 'gemini_1_0_in' });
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
  s.live.activity(true);
  s.receive({ serverContent: { inputTranscription: { text: 'Neue Frage' } } });
  expect(s.events.at(-1)).toMatchObject({ role: 'user', inputId: 'gemini_1_1_in' });
  s.live.reportPlayed({} as never);
  s.live.cancelResponse();
  s.live.submitToolResult('unknown', {} as never);
  s.live.close();
  expect(s.live.sendAudio(packet())).toBe(false);
});

test('Gemini separates interrupted input from the preceding question before turnComplete', () => {
  const s = fixture();
  s.start();
  s.receive({ serverContent: { inputTranscription: { text: 'Original question.' } } });
  s.receive({ serverContent: { outputTranscription: { text: 'Original answer' } } });
  s.receive({
    serverContent: { interrupted: true, inputTranscription: { text: 'Wait' } },
  });
  s.receive({ serverContent: { turnComplete: true } });
  s.receive({ serverContent: { inputTranscription: { text: ', please.' } } });
  s.live.activity(true);
  s.live.activity(false);
  s.receive({ serverContent: { inputTranscription: { text: 'Next question.' } } });
  expect(s.events.filter((e) => e.type === 'transcript' && e.role === 'user')).toMatchObject([
    { inputId: 'gemini_1_0_in', text: 'Original question.' },
    { inputId: 'gemini_1_1_in', text: 'Wait' },
    { inputId: 'gemini_1_1_in', text: ', please.' },
    { inputId: 'gemini_1_2_in', text: 'Next question.' },
  ]);
  s.live.close();
});

test('Gemini automatic activity detection separates questions without client activity or interim text', () => {
  const s = fixture();
  s.start();
  s.receive({ serverContent: { inputTranscription: { text: 'Which' } } });
  s.receive({ serverContent: { outputTranscription: { text: 'The current one.' } } });
  s.receive({ serverContent: { generationComplete: true } });
  s.receive({ serverContent: { inputTranscription: { text: ' build?' } } });
  s.receive({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
  s.receive({ serverContent: { inputTranscription: { text: 'And the' } } });
  s.receive({ serverContent: { inputTranscription: { text: ' release?' } } });
  expect(s.events.filter((e) => e.type === 'transcript' && e.role === 'user')).toMatchObject([
    { inputId: 'gemini_1_0_in', text: 'Which' },
    { inputId: 'gemini_1_0_in', text: ' build?' },
    { inputId: 'gemini_1_1_in', text: 'And the' },
    { inputId: 'gemini_1_1_in', text: ' release?' },
  ]);
  s.live.close();
});

test('Gemini projects independent input across generation and turn boundaries', () => {
  const s = fixture();
  const { store } = harness();
  const { id, conversationId } = store.create('/test');
  try {
    s.live.subscribe((event) => {
      if (event.type === 'transcript') rememberTranscript(store, id, event);
    });
    s.live.connect({
      ...input,
      tools: [{ name: 'read', description: 'Read an item', parameters: { type: 'object' } }],
    });
    s.ready();
    s.live.activity(true);
    s.receive({ serverContent: { inputTranscription: { text: 'Rück' } } });
    s.live.activity(false);
    s.receive({ serverContent: { outputTranscription: { text: 'Ich ' } } });
    s.receive({ toolCall: { functionCalls: [{ id: 'tool', name: 'read', args: {} }] } });
    expect(s.events.at(-1)).toMatchObject({ type: 'toolRequested', callId: 'tool' });
    s.receive({
      serverContent: { outputTranscription: { text: 'lese.' }, generationComplete: true },
    });
    s.receive({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
    s.receive({ serverContent: { inputTranscription: { text: 'meldung' } } });
    expect(s.events.at(-1)).toMatchObject({ inputId: 'gemini_1_0_in', text: 'meldung' });
    s.receive({ serverContent: { interimInputTranscription: { text: 'Einen' } } });
    s.receive({ serverContent: { inputTranscription: { text: 'Einen Moment.' } } });
    s.receive({ serverContent: { outputTranscription: { text: 'Lange' } } });
    s.receive({ serverContent: { interrupted: true, turnComplete: true } });
    s.receive({ serverContent: { outputTranscription: { text: 'Neu.' }, turnComplete: true } });
    expect(s.events.filter((event) => event.type === 'outputTurn')).toMatchObject([
      { responseId: 'gemini_1_0', interrupted: false },
      { responseId: 'gemini_1_1', interrupted: true },
      { responseId: 'gemini_1_2', interrupted: false },
    ]);
    expect(
      threadItems(store.conversations.history(id), {}, conversationId).map((row) => row.text),
    ).toEqual(['Rückmeldung', 'Ich lese.', 'Einen Moment.', 'Lange', 'Neu.']);
  } finally {
    s.live.close();
    store.close();
  }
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

test('only observed modalities on the priced model contribute to the displayed estimate', () => {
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
  const priced = 'gemini-4-live';
  expect(geminiUsage(usage, priced).estimatedUsd).toBeCloseTo(0.39);
  const unknown = geminiUsage(usage, 'custom-live');
  expect(unknown).not.toHaveProperty('estimatedUsd');
  expect(unknown).not.toHaveProperty('priceVersion');
  expect(unknown.limitEstimateUsd).toBeCloseTo(0.39);
  expect(unknown.inputTokens).toBe(100000);

  const partial = geminiUsage(
    {
      promptTokenCount: 10000,
      responseTokenCount: 10000,
      responseTokensDetails: [{ modality: 'TEXT', tokenCount: 10000 }],
      thoughtsTokenCount: 1000,
      totalTokenCount: 22000,
    },
    priced,
  );
  expect(partial.estimatedUsd).toBeCloseTo(0.045);
  expect(partial.pricingGap).toBe('token_pricing_incomplete');
  expect(partial.limitEstimateUsd).toBeCloseTo(0.099);
  expect(geminiUsage({ totalTokenCount: 10000 }, priced)).toMatchObject({
    totalTokens: 10000,
    limitEstimateUsd: 0.12,
    pricingGap: 'token_pricing_incomplete',
  });
  expect(geminiUsage({}, priced)).not.toHaveProperty('estimatedUsd');
  expect(geminiUsage({ totalTokenCount: 0 }, priced).estimatedUsd).toBe(0);
});

test('cached Gemini input is priced at the cached rate only when fully classified', () => {
  const report = {
    promptTokenCount: 100000,
    cachedContentTokenCount: 80000,
    totalTokenCount: 100000,
    promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 100000 }],
    cacheTokensDetails: [{ modality: 'AUDIO', tokenCount: 80000 }],
  };
  const priced = geminiUsage(report, 'gemini-live-1');
  expect(priced.estimatedUsd).toBeCloseTo(0.072, 9);
  expect(priced.limitEstimateUsd).toBeCloseTo(0.072, 9);
  expect(priced.priceVersion).toBe('2026-12-24');
  expect(priced).not.toHaveProperty('pricingGap');
  for (const [usage, model] of [
    [{ ...report, cacheTokensDetails: undefined }, 'gemini-live-1'],
    [{ ...report, cacheTokensDetails: [{ modality: 'AUDIO', tokenCount: 1 }] }, 'gemini-live-1'],
    [{ ...report, cacheTokensDetails: [{ modality: 'TEXT', tokenCount: 80000 }] }, 'gemini-live-1'],
    [report, 'gemini-4-live'],
  ] as const) {
    const unknown = geminiUsage(usage, model);
    expect(unknown).not.toHaveProperty('estimatedUsd');
    expect(unknown.pricingGap).toBe('token_pricing_incomplete');
    expect(unknown.limitEstimateUsd).toBeCloseTo(0.3, 9);
  }
});

test('Gemini rejects hosted tools and missing model, ignores stale socket callbacks and reports transport failures', () => {
  const s = fixture();
  expect(() => s.live.connect({ ...input, model: '' })).toThrow();
  expect(() => s.live.connect({ ...input, hostedTools: [{ type: 'web_search' }] })).toThrow(
    'local tools only',
  );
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
  expect(s.events.at(-1)).toMatchObject({ type: 'closed', reason: 'transport_error' });
  s.connections[1]!.events.closed();
  expect(
    s.events.filter((event) => event.type === 'closed' && event.providerGen === 2),
  ).toHaveLength(1);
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
            prompt: input.instructions,
            live: {
              adapter: 'gemini-live',
              adapters: { 'gemini-live': { model: input.model, voice: input.voice } },
            },
          },
        },
      },
    ],
    false,
  );
  expect(resolvedLive(config.values.profile).transport).toBe('websocket');
  const selected = configuredLive(config.values, s.factory);
  expect(selected.capabilities.toolMode).toBe('native');
  expect(() =>
    configuredLive({
      ...config.values,
      profile: {
        ...config.values.profile,
        live: { adapter: 'gemini-live', adapters: { 'gemini-live': { transport: 'webrtc' } } },
      },
    }),
  ).toThrow('Invalid adapter setting: transport');
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live: s.live,
    lease: new LastClient(),
    profile: config.values.profile,
    resolved: { ...resolvedLive(config.values.profile), maxCostUsd: 1 },
    spend: { usd: 0 },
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
    // Periodic refresh sends only when the state changes.
    s.time.advance(61000);
    expect(s.connections[0]!.sent).toHaveLength(2);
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
  const { liveSecrets } = await import('../../packages/server/src/bootstrap/secrets');
  const { liveRegistry } = await import('../../packages/server/src/bootstrap/live-registry');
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
  const registry = liveRegistry();
  const descriptor = registry.definitions.find(
    (item) => item.descriptor.id === 'gemini-live',
  )!.descriptor;
  const resolve = () => liveSecrets(profile, descriptor, options).resolve;
  expect(() => resolve()('live.gpt-live.api_key')).toThrow('Unknown secret slot');
  expect(await resolve()('api_key')()).toBe('fixture');
  expect(reads).toEqual(['GEMINI_API_KEY']);
  expect(secretSlots(profile, options, registry).get('live.gemini-live.api_key')!.name).toBe(
    'GEMINI_API_KEY',
  );
  profile.live.adapters = { 'gemini-live': { secrets: { api_key: 'env:EXPLICIT_GEMINI' } } };
  await resolve()('api_key')();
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

test('a pending or active turn blocks corrections and append until a confirmed idle boundary', () => {
  const s = fixture();
  const { store } = harness(undefined, s.time.clock);
  const id = store.create('/test').id;
  try {
    s.start();
    const text = externalEnvelope(store, id, {
      id: 'typed',
      source: 'fixture',
      kind: 'typed',
      time: s.time.clock.now(),
      text: 'Hallo',
    });
    expect(s.live.sendText(text)).toBe(true);
    const sent = s.connections[0]!.sent;
    const offset = sent.length;
    const correction = profileText('Listen to the user.');
    s.live.inject(profileText('Context'), 'silent');
    expect(s.live.steer(correction)).toBe(false);
    expect(s.events.at(-1)).toMatchObject({ type: 'steerResult', transportResult: 'unavailable' });
    s.receive({ serverContent: { outputTranscription: { text: 'Hello' } } });
    s.live.cancelResponse();
    expect(s.live.steer(correction)).toBe(false);
    s.receive({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } });
    s.time.advance(0);
    expect(sent).toHaveLength(offset);
    s.receive({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
    s.time.advance(0);
    expect(sent.at(-1)).toMatchObject({ clientContent: { turnComplete: false } });
    expect(s.live.steer(correction)).toBe(true);
    expect(s.events.at(-1)).toMatchObject({ type: 'steerResult', transportResult: 'accepted' });
  } finally {
    s.live.close();
    store.close();
  }
});

for (const change of ['expiry', 'correction'] as const) {
  test(`Gemini drops a queued notice after ${change} before sending any spoken content`, () => {
    const s = fixture();
    const f = messagesFixture();
    try {
      s.start();
      s.receive({ serverContent: { outputTranscription: { text: 'Still speaking.' } } });
      const delivery = new AttentionPlayback({ attention: f.attention, live: s.live });
      const input = {
        sender: 'External program',
        priority: 'now',
        key: 'location',
        text: 'Earlier office',
        ...(change === 'expiry' && { expires_in: 1 }),
      };
      const old = f.messages.notify(input);
      const offset = s.connections[0]!.sent.length;
      expect(delivery.inject('now')).toBe(true);
      expect(f.messages.get(old.message.id).attempts[0]?.state).toBe('pending');
      if (change === 'expiry') f.time.advance(1000);
      else f.messages.notify({ ...input, text: 'Current office' });
      s.receive({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
      s.time.advance(0);
      expect(s.connections[0]!.sent).toHaveLength(offset);
      expect(f.messages.get(old.message.id).attempts[0]?.state).toBe('interrupted');
    } finally {
      s.live.close();
      f.close();
    }
  });
}

test('barge-in, speech end and the interrupted turn do not release an append into the next user turn', () => {
  const s = fixture();
  s.start();
  const sent = s.connections[0]!.sent;
  s.receive({ serverContent: { outputTranscription: { text: 'First answer.' } } });
  s.receive({ serverContent: { interrupted: true } });
  s.live.inject(profileText('Say this later.'), 'spoken');
  s.time.advance(0);
  expect(sent).toHaveLength(1);
  s.live.activity(true);
  expect(s.live.sendAudio(packet())).toBe(true);
  s.live.activity(false);
  s.receive({ serverContent: { turnComplete: true } });
  s.time.advance(0);
  expect(sent).toHaveLength(2);
  s.receive({ serverContent: { outputTranscription: { text: 'The next answer.' } } });
  s.time.advance(0);
  expect(sent).toHaveLength(2);
  s.receive({ serverContent: { turnComplete: true } });
  s.time.advance(0);
  expect(sent.at(-1)).toMatchObject({ clientContent: { turnComplete: true } });
  s.live.close();
});

test('cancelling the last tool releases context that was waiting solely for tool calls', () => {
  const s = fixture();
  s.start();
  const sent = s.connections[0]!.sent;
  s.receive({
    toolCall: {
      functionCalls: [
        { id: 'one', name: 'read' },
        { id: 'two', name: 'read' },
      ],
    },
  });
  s.live.inject(profileText('Ready after cancellation.'), 'silent');
  s.time.advance(0);
  expect(sent).toHaveLength(1);
  s.receive({ toolCallCancellation: { ids: ['one'] } });
  s.time.advance(0);
  expect(sent).toHaveLength(1);
  s.receive({ toolCallCancellation: { ids: ['two'] } });
  s.time.advance(0);
  expect(sent.at(-1)).toMatchObject({ clientContent: { turnComplete: false } });
  s.live.close();
});

test('Gemini local defaults really use LOW Silero sensitivity and preserve explicit choices', async () => {
  const { welcomeFrame } = await import('../../packages/server/src/ingress/relay-output');
  const { store, db } = harness();
  const session = store.create('/test');
  const profile = effectiveConfig([], false).values.profile;
  profile.prompt = 'Fixture prompt';
  profile.live = {
    adapter: 'gemini-live',
    adapters: { 'gemini-live': { interruptionSource: 'local' } },
  };
  const welcome = () =>
    welcomeFrame(session, { profile, resolved: resolvedLive(profile) }, 'token', false);
  expect(welcome().detector.startThreshold).toBe(0.8);
  profile.live.adapters!['gemini-live']!.startSensitivity = 'high';
  expect(welcome().detector.startThreshold).toBe(0.65);
  profile.live = { adapter: 'gpt-live', adapters: { 'gpt-live': { responsesModel: 'fixture' } } };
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
    profile.live = {
      adapter: 'gemini-live',
      adapters: { 'gemini-live': { interruptionSource: 'local' } },
    };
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
