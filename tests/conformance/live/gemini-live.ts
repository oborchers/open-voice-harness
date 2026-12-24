import { expect } from 'bun:test';
import { longMaterial, type LiveCase, type LiveFixture } from '../live';

const detectionCases = [
  { variant: 'default', settings: {}, source: 'provider', detection: undefined },
  {
    variant: 'configured',
    settings: {
      interruptionSource: 'provider',
      voice: 'Kore',
      startSensitivity: 'high',
      endSensitivity: 'low',
      prefixPaddingMs: 0,
      silenceDurationMs: 275,
    },
    source: 'provider',
    detection: {
      startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
      endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
      prefixPaddingMs: 0,
      silenceDurationMs: 275,
    },
  },
  {
    variant: 'off',
    settings: { interruptionSource: 'local' },
    source: 'local',
    detection: { disabled: true },
  },
] as const;

// The default case sets no model, so it also proves the shipped default.
const models = ['gemini-live-1', 'gemini-4-live'] as const;
const cases = models.flatMap((model) => detectionCases.map((value) => ({ ...value, model })));

export const geminiCases: LiveCase[] = cases.map(
  ({ model, variant, settings, source, detection }) => ({
    settings: model === 'gemini-live-1' ? settings : { ...settings, model },
    ready(peer) {
      peer.receive({ setupComplete: {} });
    },
    observeInjection(f, position) {
      expect(f.peer.sent).toHaveLength(position);
      f.peer.advance(0);
      expect(f.peer.sent.slice(position).map((value) => JSON.parse(value) as object)).toEqual([
        {
          clientContent: {
            turns: [
              {
                role: 'user',
                parts: [{ text: JSON.stringify({ external: f.envelope(longMaterial) }) }],
              },
            ],
            turnComplete: false,
          },
        },
      ]);
      expect(f.events.at(-1)).toEqual({
        type: 'injectSent',
        providerGen: 7,
        ids: ['large_context'],
        mode: 'silent',
      });
    },
    async exercise(f, probe) {
      const { peer, events } = f;
      expect(peer.urls[0]).toBe(
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
      );
      const { setup } = JSON.parse(peer.sent[0]!) as { setup: object };
      await probe('model:' + model, () => {
        expect(setup).toMatchObject({
          model: 'models/' + model,
          systemInstruction: { parts: [{ text: 'Fixture prompt.' }] },
          generationConfig: {
            responseModalities: ['AUDIO'],
          },
        });
      });
      await probe('context:compression', () => {
        expect(setup).toHaveProperty('contextWindowCompression', { slidingWindow: {} });
      });
      await probe('tools:native', () => verifyNativeTools(f, setup));
      await probe('audio', () => verifyAudio(f, source === 'local'));
      await probe('interruption:' + source, () => {
        expect(f.selection.resolved.interruptionSource).toBe(source);
        peer.receive({ serverContent: { interrupted: true } });
        expect(events.at(-1)).toMatchObject({ type: 'outputInterrupted', observation: 'observed' });
      });
      await probe('speech-detection:' + variant, () => {
        if (detection === undefined) expect(setup).not.toHaveProperty('realtimeInputConfig');
        else
          expect(setup).toHaveProperty('realtimeInputConfig', {
            automaticActivityDetection: detection,
          });
        if (variant === 'configured')
          expect(setup).toHaveProperty('generationConfig.speechConfig', {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          });
        else expect(setup).not.toHaveProperty('generationConfig.speechConfig');
      });
      await probe('speech-detection:invalid', () => {
        expect(() =>
          f.registry.resolveLive({
            ...f.profile,
            live: {
              adapter: 'gemini-live',
              adapters: { 'gemini-live': { interruptionSource: 'provider', prefixPaddingMs: -1 } },
            },
          }),
        ).toThrow('Invalid adapter setting: prefixPaddingMs');
        expect(peer.sockets).toHaveLength(1);
      });
      peer.receive({
        usageMetadata: {
          promptTokenCount: 100,
          responseTokenCount: 40,
          thoughtsTokenCount: 7,
          promptTokensDetails: [{ modality: 'TEXT', tokenCount: 60 }],
          responseTokensDetails: [{ modality: 'TEXT', tokenCount: 10 }],
        },
      });
      verifyUsage(f);
      await probe('resume', () => verifyResumption(f));
    },
  }),
);

async function verifyResumption(f: LiveFixture): Promise<void> {
  const { peer, events, live } = f;
  expect(JSON.parse(peer.sent[0]!) as object).toMatchObject({
    setup: { sessionResumption: {} },
  });
  peer.receive({ goAway: { timeLeft: '10s' } });
  expect(peer.sockets).toHaveLength(1);
  peer.receive({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } });
  peer.receive({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
  peer.receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'boundary' } });
  expect(peer.sockets).toHaveLength(2);
  await Promise.resolve();
  expect(JSON.parse(peer.sent.at(-1)!) as object).toMatchObject({
    setup: { sessionResumption: { handle: 'boundary' } },
  });
  const sent = peer.sent.length;
  peer.receive({ setupComplete: {} });
  expect(peer.sent).toHaveLength(sent);
  expect(events.at(-1)).toMatchObject({
    type: 'transportRenewed',
    phase: 'completed',
    providerGen: 7,
  });
  expect(events.filter(({ type }) => type === 'ready')).toHaveLength(1);
  expect(events.some(({ type }) => type === 'closed')).toBe(false);
  expect(live.sendText?.(f.envelope('New user turn.'))).toBe(true);
  peer.receive({ sessionResumptionUpdate: { resumable: true, newHandle: 'unsafe' } });
  peer.sockets[1]!.events.closed(1008);
  expect(peer.sockets).toHaveLength(2);
  expect(events.slice(-2)).toMatchObject([
    {
      type: 'transportRenewed',
      phase: 'failed',
      failure: 'unsafe_boundary',
      providerGen: 7,
      closeCode: 1008,
    },
    { type: 'closed', providerGen: 7, closeCode: 1008 },
  ]);
}

function verifyNativeTools(f: LiveFixture, setup: object) {
  expect(f.live.capabilities.toolMode).toBe('native');
  expect(setup).toMatchObject({
    tools: [
      {
        functionDeclarations: [
          { name: 'read', parametersJsonSchema: { type: 'object' }, behavior: 'NON_BLOCKING' },
        ],
      },
    ],
  });
  const { peer, live, events } = f;
  peer.receive({
    toolCall: {
      functionCalls: [
        { id: 'cancelled', name: 'read', args: {} },
        { id: 'unaffected', name: 'read', args: {} },
      ],
    },
  });
  expect(events.filter(({ type }) => type === 'toolRequested')).toMatchObject([
    { providerGen: 7, callId: 'cancelled', name: 'read', responseId: 'gemini_7_0' },
    { providerGen: 7, callId: 'unaffected', name: 'read', responseId: 'gemini_7_0' },
  ]);
  const result = f.envelope('{"status":"succeeded","result":"ok"}');
  const sent = peer.sent.length;
  const cancellation = { toolCallCancellation: { ids: ['cancelled'] } };
  peer.receive(cancellation);
  peer.receive(cancellation);
  expect(events.filter(({ type }) => type === 'toolCancelled')).toEqual([
    { type: 'toolCancelled', providerGen: 7, callId: 'cancelled' },
  ]);
  live.submitToolResult('cancelled', result, 7);
  expect(peer.sent).toHaveLength(sent);
  live.submitToolResult('unaffected', result, 7);
  expect(peer.sent).toHaveLength(sent + 1);
  expect(JSON.parse(peer.sent.at(-1)!) as object).toMatchObject({
    toolResponse: {
      functionResponses: [
        {
          id: 'unaffected',
          name: 'read',
          response: {
            output: { status: 'succeeded', result: 'ok', id: result.id, source: result.source },
          },
          scheduling: 'WHEN_IDLE',
        },
      ],
    },
  });
}

function verifyUsage(f: LiveFixture) {
  expect(f.events.at(-1)).toMatchObject({
    type: 'usage',
    providerGen: 7,
    reporting: 'delta',
    estimate: true,
    priceVersion: f.selection.descriptor.usage.pricing!.version,
    tokens: { input: { text: 60, audio: 0 }, output: { text: 10, audio: 0 }, thoughts: 7 },
    inputTokens: 100,
    outputTokens: 47,
    estimatedUsd: 0.00009,
    pricingGap: 'token_pricing_incomplete',
  });
  expect(f.events.at(-1)).not.toHaveProperty('final');
}

function verifyAudio(f: LiveFixture, local: boolean) {
  const { peer, live, events } = f;
  const audio = {
    realtimeInput: { audio: { data: btoa('4\u0012'.repeat(4)), mimeType: 'audio/pcm;rate=16000' } },
  };
  live.activity?.(true);
  live.activity?.(false);
  const realtime = peer.sent
    .slice(1)
    .map((payload) => JSON.parse(payload) as object)
    .filter((payload) => Object.hasOwn(payload, 'realtimeInput'));
  expect(realtime).toEqual(
    local
      ? [{ realtimeInput: { activityStart: {} } }, audio, { realtimeInput: { activityEnd: {} } }]
      : [audio],
  );
  const data = btoa('4\u0012');
  peer.receive({
    serverContent: {
      modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] },
    },
  });
  expect(events.at(-1)).toMatchObject({ type: 'audio', audio: data, position: 0 });
  const input = f.envelope('Typed user input.');
  expect(live.sendText?.(input)).toBe(true);
  expect(JSON.parse(peer.sent.at(-1)!) as object).toEqual({ realtimeInput: { text: input.text } });
}
