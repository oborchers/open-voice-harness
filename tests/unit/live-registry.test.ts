import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
const fakeConfig = () =>
  effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
import { FakeLive, liveAdapterDefinitions, registerLiveAdapter } from '@ovh/live';
import { LiveAdapterDescriptor } from '../../packages/core/src/generated/validators.js';
import {
  dispatcherSecrets,
  liveSecrets,
  summarySecrets,
} from '../../packages/server/src/bootstrap/secrets';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { welcomeFrame } from '../../packages/server/src/ingress/relay-output';
import { harness } from './helpers';

test('the three built-in adapters supply valid descriptors with unique IDs', () => {
  const definitions = liveAdapterDefinitions();
  expect(definitions.map(({ descriptor }) => descriptor.id).sort()).toEqual([
    'fake',
    'gemini-live',
    'gpt-live',
  ]);
  for (const { descriptor } of definitions) expect(LiveAdapterDescriptor(descriptor)).toBe(true);
  expect(() => liveRegistry([definitions[0]!])).toThrow('Duplicate Live adapter: fake');
});

test('the welcome frame uses the registered adapter’s resolved transport and detector', () => {
  const fixture = liveRegistry().resolveLive(fakeConfig().values.profile);
  const extra = registerLiveAdapter({
    descriptor: { ...fixture.descriptor, id: 'fixture', transports: ['webrtc'] },
    validate: ({ settings }) => settings,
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
  profile.live = { adapter: 'fixture' };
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

test('every credential owner rejects an unqualified unknown slot and a qualified slot from another owner', () => {
  const registry = liveRegistry();
  const profile = effectiveConfig([], false).values.profile;
  const options = { home: '/unused' };
  const gemini = registry.definitions.find(
    ({ descriptor }) => descriptor.id === 'gemini-live',
  )!.descriptor;
  profile.dispatcher = {
    adapter: 'openai',
    model: 'fixture',
    api_key: 'env:OVH_DISPATCHER_FIXTURE',
  };
  profile.summary = { adapter: 'responses', api_key: 'env:OVH_SUMMARY_FIXTURE' };
  const owners = [
    liveSecrets(profile, gemini, options),
    dispatcherSecrets(profile, options),
    summarySecrets(profile, options),
  ];
  try {
    for (const { resolve } of owners) {
      expect(() => resolve('other')).toThrow('Unknown secret slot');
      expect(() => resolve('live.gpt-live.api_key')).toThrow('Unknown secret slot');
      expect(typeof resolve('api_key')).toBe('function');
    }
    profile.live.adapters = {
      'gemini-live': { secrets: { unexpected: 'env:OVH_UNUSED_FIXTURE' } },
    };
    expect(() => registry.validateProfiles(profile)).toThrow(
      'Unknown secret slot: live.gemini-live.unexpected',
    );
  } finally {
    registry.close();
  }
});
