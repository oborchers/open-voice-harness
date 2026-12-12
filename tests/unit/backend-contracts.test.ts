import { expect, test } from 'bun:test';
import {
  conversationId,
  effectiveConfig,
  parseConfig,
  requireEffectGuarantee,
  taskTitle,
} from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { EffectGuarantee } from '@ovh/core/contracts';

const sessionId = parseId('ses', 'ses_' + '1'.repeat(26));
test('conversation identity and speakable title are deterministic', () => {
  expect(conversationId(sessionId)).toBe(parseId('conv', 'conv_' + '1'.repeat(26)));
  expect(taskTitle(undefined, 'Tests')).toBe('Tests');
  expect(taskTitle('   ', 'Tests')).toBe('Tests');
  expect(taskTitle(' Recherche ', 'Tests')).toBe('Recherche');
  expect(taskTitle('x'.repeat(121), 'Tests')).toHaveLength(120);
});
test('guarantee minimum defaults to opaque and rejects every stronger unproven requirement', () => {
  requireEffectGuarantee();
  const modes: EffectGuarantee[] = ['opaque', 'observed', 'gated'];
  for (const [actualIndex, actual] of modes.entries())
    for (const [minimumIndex, minimum] of modes.entries()) {
      if (actualIndex < minimumIndex)
        expect(() => requireEffectGuarantee(actual, minimum)).toThrow('below profile minimum');
      else requireEffectGuarantee(actual, minimum);
    }
  expect(effectiveConfig([], false).values.profile.minimum_effect_guarantee).toBe('opaque');
});
test('credential references and delegation modes are schema-checked independently of implementation selectors', () => {
  expect(
    parseConfig({
      config_version: 1,
      profile: {
        live: {
          adapter: 'future-adapter',
          adapters: { 'future-adapter': { delegation: 'client' } },
        },
        credentials: { model: { store: 'keyring', name: 'MODEL_KEY' } },
        minimum_effect_guarantee: 'observed',
      },
    }).profile?.live?.adapters?.['future-adapter']?.delegation,
  ).toBe('client');
  for (const profile of [
    { credentials: { model: { store: 'environment', name: 'sk_fixture_value' } } },
    { live: { adapters: { fake: { secrets: { api_key: 'sk-fixture-value' } } } } },
    { summary: { adapter: 'responses', api_key: 'sk-fixture-value' } },
    { live: { adapter: 'fake', delegation: 'unreviewed-mode' } },
    { minimum_effect_guarantee: 'best-effort' },
  ])
    expect(() => parseConfig({ config_version: 1, profile })).toThrow();
});
