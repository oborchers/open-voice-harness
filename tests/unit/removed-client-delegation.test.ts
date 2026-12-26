import { expect, test } from 'bun:test';
import { parseConfig } from '@ovh/core';

const layer = (profile: object) => () => parseConfig({ config_version: 1, profile });

test('a profile with client delegation is told every line to delete at once', () => {
  const profile = {
    live: {
      adapters: {
        'gpt-live': {
          delegation: 'client',
          clientReadOnly: true,
          confirmationTimeoutSeconds: 60,
        },
      },
    },
    voice_agent_targets: { worker: false },
  };
  expect(layer(profile)).toThrow(
    'Client delegation was removed. Remove from [profile.live.adapters.gpt-live]: delegation, clientReadOnly, confirmationTimeoutSeconds. GPT-Live then uses Responses delegation, which needs responsesModel there. Remove [profile.voice_agent_targets]. It no longer blocks voice handoffs to any agent.',
  );
});

test('each removed setting is refused on its own, whatever its value', () => {
  expect(layer({ live: { adapters: { 'gpt-live': { delegation: 'responses' } } } })).toThrow(
    'Remove from [profile.live.adapters.gpt-live]: delegation.',
  );
  // The settings file of the voice handoffs switch can hold nothing else.
  expect(layer({ voice_agent_targets: {} })).toThrow('Remove [profile.voice_agent_targets].');
});

test('a profile without these lines loads, and other adapters keep their own settings', () => {
  expect(
    layer({ live: { adapters: { 'gpt-live': { responsesModel: 'fixture' } } } }),
  ).not.toThrow();
  expect(
    layer({ live: { adapters: { 'future-adapter': { delegation: 'client' } } } }),
  ).not.toThrow();
});
