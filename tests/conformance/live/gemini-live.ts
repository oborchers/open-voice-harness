import { expect } from 'bun:test';
import type { LiveCase, LiveFixture } from '../live';

export const geminiCases: LiveCase[] = (['local', 'provider'] as const).map(
  (interruptionSource) => ({
    settings: { interruptionSource },
    ready(peer) {
      peer.receive({ setupComplete: {} });
    },
    exercise(f) {
      const { peer, live, events } = f;
      expect(f.selection.resolved.interruptionSource).toBe(interruptionSource);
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
