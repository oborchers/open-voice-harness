import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { FakeLive, liveAdapterDefinitions, registerLiveAdapter } from '@ovh/live';
import { LiveAdapterDescriptor } from '../../packages/core/src/generated/validators.js';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { scheduler } from '../../packages/server/src/platform/provider';
import { welcomeFrame } from '../../packages/server/src/ingress/relay-output';
import { harness } from './helpers';

test('the three built-in adapters supply valid descriptors with unique IDs', () => {
  const definitions = liveAdapterDefinitions(scheduler);
  expect(definitions.map(({ descriptor }) => descriptor.id).sort()).toEqual([
    'fake',
    'gemini-live',
    'gpt-live',
  ]);
  for (const { descriptor } of definitions) expect(LiveAdapterDescriptor(descriptor)).toBe(true);
  expect(() => liveRegistry([definitions[0]!])).toThrow('Duplicate Live adapter: fake');
});

test('the welcome frame uses the registered adapter’s resolved transport and detector', () => {
  const fixture = liveRegistry().resolveLive(effectiveConfig([], false).values.profile);
  const extra = registerLiveAdapter({
    descriptor: { ...fixture.descriptor, id: 'fixture', transports: ['webrtc'] },
    validate: ({ connection }) => connection,
    resolve: (connection) => ({
      ...fixture.resolved,
      connection,
      transport: 'webrtc',
      interruptionSource: 'provider',
      localDetector: { implementation: 'silero', startThreshold: 0.91 },
    }),
    create: () => new FakeLive(),
  });
  const registry = liveRegistry([extra]);
  const profile = effectiveConfig([], false).values.profile;
  profile.live = { adapter: 'fixture', transport: 'websocket', interruptionSource: 'local' };
  const { resolved } = registry.resolveLive(profile);
  const { store } = harness();
  try {
    expect(
      welcomeFrame(store.create('/test'), { profile, resolved }, 'fixture', false),
    ).toMatchObject({
      transport: 'webrtc',
      interruptionSource: 'provider',
      detector: { implementation: 'silero', startThreshold: 0.91 },
    });
  } finally {
    registry.close();
    store.close();
  }
});
