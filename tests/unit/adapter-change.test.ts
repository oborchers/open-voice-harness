import { expect, test } from 'bun:test';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import { adapterChange, findAdapter } from '../../apps/web/ui/adapter-change';

type Values = Record<string, string | number | boolean>;
const adapter = (overrides: Values, defaults: Values = {}) =>
  ({
    descriptor: { id: 'gpt-live', configVersion: 3, settings: [] },
    values: { ...defaults, ...overrides },
    defaults,
    overrides,
    origins: {},
    issues: [],
    selectable: true,
  }) as unknown as LiveSettings['adapters'][number];

const settings = (current: LiveSettings['adapters'][number]) =>
  ({
    selected: 'gpt-live',
    selectedOrigin: 'global',
    applies: 'next-call',
    adapters: [current],
  }) as unknown as LiveSettings;

function run(
  overrides: Record<string, string | number | boolean>,
  defaults: Record<string, string | number | boolean> = {},
) {
  const saved: LiveSettingsInput[] = [];
  const current = adapter(overrides, defaults);
  const changes = adapterChange(settings(current), current, (input) => {
    saved.push(input);
  });
  return { saved, ...changes };
}

test('findAdapter returns the selected adapter and undefined when it is not listed', () => {
  const current = adapter({});
  expect(findAdapter(settings(current))).toBe(current);
  expect(findAdapter({ ...settings(current), selected: 'other' })).toBeUndefined();
});

test('a changed value is saved as an override with the adapter config version', () => {
  const { saved, change } = run({ voice: 'nuri' }, { speed: 1 });
  change('voice', 'juni');
  expect(saved).toEqual([
    { adapters: { 'gpt-live': { configVersion: 3, values: { voice: 'juni' } } } },
  ]);
});

test('a value equal to the default removes its override', () => {
  const { saved, change } = run({ flag: false, voice: 'juni' }, { flag: true });
  change('flag', true);
  expect(saved[0]!.adapters!['gpt-live']!.values).toEqual({ voice: 'juni' });
});

test('zero removes an override that has no default, such as an unlimited limit', () => {
  const { saved, change } = run({ limit: 5 });
  change('limit', 0);
  expect(saved[0]!.adapters!['gpt-live']!.values).toEqual({});
});

test('clearing a value removes its override, and clearing an unset one saves nothing', () => {
  const { saved, change } = run({ voice: 'juni' });
  change('voice', undefined);
  expect(saved[0]!.adapters!['gpt-live']!.values).toEqual({});
  change('speed', undefined);
  expect(saved).toHaveLength(1);
});

test('saveFields can reset the language together with the values', () => {
  const { saved, saveFields } = run({});
  saveFields({ voice: 'nuri' }, true);
  expect(saved).toEqual([
    { language: null, adapters: { 'gpt-live': { configVersion: 3, values: { voice: 'nuri' } } } },
  ]);
});
