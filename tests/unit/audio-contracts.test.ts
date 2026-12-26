import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';

test('live adapter selection retains its layer origin', () => {
  const defaults = effectiveConfig([], false);
  expect(defaults.selectedAdapter).toBeUndefined();
  expect(defaults.values.profile.live).toEqual({});
  const config = effectiveConfig(
    [
      {
        name: 'profile:example',
        value: { config_version: 1, profile: { live: { adapter: 'gpt-live' } } },
      },
      { name: 'project', value: { config_version: 1, profile: { budget: 2000 } } },
    ],
    true,
  );
  expect(config.selectedAdapter).toEqual({ name: 'gpt-live', origin: 'profile:example' });
});
