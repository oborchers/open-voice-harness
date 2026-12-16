import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { ModelConfig } from '@ovh/core/contracts';
import {
  applyModelRoles,
  loadModelRoles,
  modelConnectionSettings,
  updateModelRoles,
} from '../../packages/server/src/bootstrap/model-role-connections';

function configured(dispatcher: ModelConfig) {
  return effectiveConfig(
    [{ name: 'global', value: { config_version: 1, profile: { dispatcher } } }],
    false,
  );
}

test('inheritance traces SDK effort and an explicit provider default clears the SDK option', () => {
  const base = configured({
    adapter: 'openai',
    model: 'gpt-6-luna',
    base_url: 'https://api.openai.com/v1/',
    provider_options: { openai: { reasoningEffort: 'high', reasoningSummary: null } },
  });
  const effective = structuredClone(base);
  const override = updateModelRoles(base.values.profile, undefined, {
    dispatcher: { reasoningEffort: 'provider-default' },
  });
  applyModelRoles(effective.values.profile, override, effective.origins);
  const connection = modelConnectionSettings(base, effective, 'dispatcher', override.dispatcher);
  expect(connection).toMatchObject({
    provider: 'OpenAI',
    inheritedEffort: 'high',
    inheritedEffortOrigin: 'global',
    effortOrigin: 'browser-settings',
  });
  expect(connection?.reasoningEffort).toBeUndefined();
  expect(effective.values.profile.dispatcher?.provider_options?.['openai']).toEqual({
    reasoningSummary: null,
  });
  expect(base.values.profile.dispatcher?.provider_options?.['openai']).toEqual({
    reasoningEffort: 'high',
    reasoningSummary: null,
  });
});

test('read-only endpoints keep their declared model and report effort only where it applies', () => {
  const inputs: { config: ModelConfig; provider: string; effort?: string }[] = [
    {
      config: {
        adapter: 'openai-compatible',
        model: 'gpt-6-luna',
        base_url: 'http://localhost:9000/v1',
        provider_options: { compatible: { reasoning: { effort: 'low' } } },
      },
      provider: 'OpenAI-compatible endpoint',
      effort: 'low',
    },
    {
      config: { adapter: 'openai', model: 'gpt-6-luna', api: 'chat-completions' },
      provider: 'OpenAI',
    },
    {
      config: { adapter: 'openai', model: 'gpt-6-luna', base_url: 'http://localhost:9000/v1' },
      provider: 'OpenAI',
    },
    {
      config: { adapter: 'anthropic', model: 'fixture', reasoning_effort: 'medium' },
      provider: 'Anthropic',
    },
    { config: { adapter: 'extension', model: 'fixture' }, provider: 'extension' },
  ];
  for (const { config, provider, effort } of inputs) {
    const base = configured(config);
    const settings = modelConnectionSettings(base, base, 'dispatcher')!;
    expect(settings.provider).toBe(provider);
    expect(settings.reasoningEffort).toBe(effort);
    expect(settings.choices).toEqual([
      { model: config.model, label: config.model, titleEligible: false, available: true },
    ]);
    if (effort) expect(settings.effortOrigin).toBe('global');
    expect(() =>
      updateModelRoles(base.values.profile, undefined, {
        dispatcher: { reasoningEffort: 'high' },
      }),
    ).toThrow('unverified');
  }
  expect(
    loadModelRoles(configured(inputs[0]!.config).values.profile, {
      dispatcher: { model: 'gpt-6.1-terra' },
      titles: 'off',
    }),
  ).toEqual({ titles: 'off' });
});
