import { expect } from 'bun:test';
import { longMaterial, type LiveCase, type LiveFixture } from '../live';

export const geminiCases: LiveCase[] = (['local', 'provider'] as const).map(
  (interruptionSource) => ({
    settings: {
      interruptionSource,
      ...(interruptionSource === 'provider'
        ? {
            startSensitivity: 'high',
            endSensitivity: 'low',
            prefixPaddingMs: 125,
            silenceDurationMs: 275,
          }
        : {}),
    },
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
      await probe('model:gemini-4-live', () => {
        expect(setup).toMatchObject({
          model: 'models/gemini-4-live',
          systemInstruction: { parts: [{ text: 'Fixture prompt.' }] },
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
          },
        });
      });
      await probe('tools:native', () => verifyNativeTools(f, setup));
      await probe('audio', () => verifyAudio(f, interruptionSource === 'local'));
      await probe('interruption:' + interruptionSource, () => {
        expect(f.selection.resolved.interruptionSource).toBe(interruptionSource);
        expect(setup).toMatchObject({
          realtimeInputConfig: {
            activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
            automaticActivityDetection:
              interruptionSource === 'local'
                ? { disabled: true }
                : {
                    startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
                    endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
                    prefixPaddingMs: 125,
                    silenceDurationMs: 275,
                  },
          },
        });
        peer.receive({ serverContent: { interrupted: true } });
        expect(events.at(-1)).toMatchObject({ type: 'outputInterrupted', observation: 'observed' });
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
    },
  }),
);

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
    tokens: { input: { text: 60, audio: 40 }, output: { text: 10, audio: 30 }, thoughts: 7 },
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
  const input = f.envelope('Typed user input.');
  expect(live.sendText?.(input)).toBe(true);
  expect(JSON.parse(peer.sent.at(-1)!) as object).toEqual({ realtimeInput: { text: input.text } });
  const data = btoa('4\u0012');
  peer.receive({
    serverContent: {
      modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] },
    },
  });
  expect(events.at(-1)).toMatchObject({ type: 'audio', audio: data, position: 0 });
}
