import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { publicConfig } from '../../packages/server/src/bootstrap/public-config';

test('effective settings project only public fields and their origins', () => {
  const registry = liveRegistry();
  const config = effectiveConfig(
    [
      {
        name: 'profile',
        value: {
          config_version: 1,
          profile: {
            live: {
              adapter: 'gpt-live',
              adapters: {
                'gpt-live': {
                  model: 'gpt-live-1.1',
                  responsesModel: 'private-model',
                  secrets: { api_key: 'env:PRIVATE_REFERENCE' },
                },
              },
            },
          },
        },
      },
    ],
    false,
  );
  try {
    expect(publicConfig(config, registry)).toMatchObject({
      values: {
        profile: {
          live: {
            adapter: 'gpt-live',
            adapters: {
              'gpt-live': { model: 'gpt-live-1.1' },
            },
          },
        },
      },
      origins: { 'profile.live.adapters.gpt-live.model': 'profile' },
      selectedAdapter: { name: 'gpt-live', origin: 'profile' },
    });
    const text = JSON.stringify(publicConfig(config, registry));
    for (const hidden of ['PRIVATE_REFERENCE', 'private-model', 'responsesModel', 'secrets'])
      expect(text).not.toContain(hidden);
    delete config.values.profile.live.adapter;
    expect(() => publicConfig(config, registry)).toThrow('Live setup required');
    config.values.profile.live.adapter = 'fake';
    delete config.values.profile.earcon_assets;
    delete config.values.server.api_scope;
    delete config.values.server.api_port;
    delete config.selectedAdapter;
    const defaults = publicConfig(config, registry);
    expect(defaults.selectedAdapter).toEqual({ name: 'fake', origin: 'defaults' });
    expect(defaults.values.profile.earcon_assets).toBeUndefined();
    expect(defaults.values.server.api_scope).toBeUndefined();
    expect(defaults.values.server.api_port).toBeUndefined();
  } finally {
    registry.close();
  }
});
