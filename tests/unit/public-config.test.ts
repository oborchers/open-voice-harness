import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { browserEffectiveConfig } from '../../packages/server/src/bootstrap/browser-effective-config';
import { earconSettings } from '../../packages/server/src/bootstrap/earcon-settings';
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

test('browser configuration keeps layer names private and hides paths within display values', () => {
  const registry = liveRegistry();
  const config = effectiveConfig(
    [
      {
        name: 'profile:project:private-profile',
        value: {
          config_version: 1,
          server: { api_scope: 'local', api_port: 0 },
          profile: {
            live: {
              adapter: 'gpt-live',
              adapters: {
                'gpt-live': {
                  model: '/private/model-fixture',
                  responsesModel: 'private-responses',
                  secrets: { api_key: 'secret:PRIVATE_BINDING' },
                },
              },
            },
            agent_jobs: { agents: ['private-agent'] },
          },
        },
      },
    ],
    true,
  );
  const sounds = earconSettings(config, {}).get(config, {});
  const loaded = {
    config,
    cwd: '/fixture/work',
    home: '/fixture/home',
    profileFile: '/fixture/home/profiles/default/profile.toml',
  };
  try {
    const browser = browserEffectiveConfig(loaded, registry, sounds);
    expect(browser.capabilities?.profileFile).toBe('OVH home: profiles/default/profile.toml');
    expect(browser.voice.model).toEqual({
      label: 'Model',
      value: 'Hidden',
      source: 'project-profile',
    });
    const settings = browser.sections.flatMap((section) => section.settings);
    expect(settings).toContainEqual({
      label: 'Provider key source',
      value: 'Secret store',
      source: 'project-profile',
    });
    expect(settings).toContainEqual({
      label: 'Local API port',
      value: 'Automatic',
      source: 'project-profile',
    });
    expect(settings).toContainEqual({
      label: 'Agents allowed to receive work',
      value: 1,
      source: 'project-profile',
    });
    for (const hidden of ['private-profile', '/private/', 'PRIVATE_BINDING', 'private-agent'])
      expect(JSON.stringify(browser)).not.toContain(hidden);

    delete config.values.profile.live.adapters?.['gpt-live']?.secrets;
    expect(browserEffectiveConfig(loaded, registry, sounds).sections[0]?.settings).toContainEqual({
      label: 'Provider key source',
      value: 'Environment',
      source: 'environment',
    });
  } finally {
    registry.close();
  }
});
