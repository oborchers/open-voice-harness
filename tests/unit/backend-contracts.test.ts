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
import { database, harness } from './helpers';

const sessionId = parseId('ses', 'ses_' + '1'.repeat(26));
test('legacy conversation identity and speakable title have deterministic fallbacks', () => {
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
        live: { adapter: 'future-adapter', delegation: 'client' },
        credentials: { model: { store: 'keyring', name: 'MODEL_KEY' } },
        minimum_effect_guarantee: 'observed',
      },
    }).profile?.live?.delegation,
  ).toBe('client');
  for (const profile of [
    { credentials: { model: { store: 'environment', name: 'sk_fixture_value' } } },
    { api_key: 'sk-fixture-value' },
    { summary: { adapter: 'responses', api_key: 'sk-fixture-value' } },
    { live: { adapter: 'fake', delegation: 'unreviewed-mode' } },
    { minimum_effect_guarantee: 'best-effort' },
  ])
    expect(() => parseConfig({ config_version: 1, profile })).toThrow();
});
test('base-revision database rows remain readable with lazy conversation identity and title', async () => {
  const db = database();
  db.exec(await Bun.file('tests/fixtures/backend-contracts-base.sql').text());
  const { store } = harness(db);
  const session = store.resume('/fixture');
  expect(session.id).toBe(sessionId);
  expect(session.conversationId).toBeUndefined();
  expect(conversationId(session.id)).toBe(parseId('conv', 'conv_' + '1'.repeat(26)));
  const task = store.records(session.id).find((row) => row.id.startsWith('task_'))!;
  expect(task.state).toBe('completed');
  expect('conversationId' in task).toBe(false);
  expect(taskTitle(undefined, 'Legacy task')).toBe('Legacy task');
  expect(store.records(session.id)).toHaveLength(1);
  store.close();
});
