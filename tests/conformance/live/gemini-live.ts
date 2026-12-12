import { expect } from 'bun:test';
import { longMaterial } from '../live';
import type { LiveCase, LiveFixture } from '../live';

export const geminiCases: LiveCase[] = (['local', 'provider'] as const).map(
  (interruptionSource) => ({
    settings: { interruptionSource },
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
    exercise(f) {
      const { peer, live, events } = f;
      expect(f.selection.resolved.interruptionSource).toBe(interruptionSource);
      verifyNativeTools(f);
      const offset = peer.sent.length;
      live.activity?.(true);
      live.activity?.(false);
      expect(peer.sent.slice(offset).map((payload) => JSON.parse(payload) as object)).toEqual(
        interruptionSource === 'local'
          ? [{ realtimeInput: { activityStart: {} } }, { realtimeInput: { activityEnd: {} } }]
          : [],
      );
      peer.receive({ serverContent: { interrupted: true } });
      expect(events.at(-1)).toMatchObject({ type: 'outputInterrupted', observation: 'observed' });
      const setup = JSON.parse(peer.sent[0]!) as {
        setup: { realtimeInputConfig: { automaticActivityDetection: { disabled?: boolean } } };
      };
      expect(setup.setup.realtimeInputConfig.automaticActivityDetection.disabled === true).toBe(
        interruptionSource === 'local',
      );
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

function verifyNativeTools(f: LiveFixture) {
  expect(f.live.capabilities.toolMode).toBe('native');
  expect(f.selection.descriptor.tools.modes).toEqual(['native']);
  const setup = JSON.parse(f.peer.sent[0]!) as object;
  expect(setup).toMatchObject({
    setup: {
      tools: [
        {
          functionDeclarations: [
            { name: 'read', parametersJsonSchema: { type: 'object' }, behavior: 'NON_BLOCKING' },
          ],
        },
      ],
    },
  });
  f.peer.receive({ toolCall: { functionCalls: [{ id: 'tool', name: 'read', args: {} }] } });
  expect(f.events.at(-1)).toMatchObject({
    type: 'toolRequested',
    callId: 'tool',
    responseId: 'gemini_7_0',
  });
  f.live.submitToolResult('tool', f.envelope('{"status":"succeeded","result":"ok"}'));
  expect(JSON.parse(f.peer.sent.at(-1)!) as object).toMatchObject({
    toolResponse: {
      functionResponses: [
        {
          id: 'tool',
          name: 'read',
          response: { output: { status: 'succeeded', result: 'ok' } },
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
