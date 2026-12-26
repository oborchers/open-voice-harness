import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import { liveAdapterDefinitions } from '@ovh/live';
import type { AdapterSettingsBlock, RegisteredLiveAdapter } from '@ovh/core/contracts';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import type { CatalogResult } from '../../packages/server/src/bootstrap/live-models';
import {
  selectionIssue,
  validateChanges,
  validateSelections,
  type ModelList,
} from '../../packages/server/src/bootstrap/settings/validation';

const fake = liveAdapterDefinitions().find(({ descriptor }) => descriptor.id === 'fake')!;
const definition: RegisteredLiveAdapter = {
  ...fake,
  descriptor: {
    ...fake.descriptor,
    id: 'fixture',
    settings: [
      {
        key: 'model',
        label: 'Model',
        kind: 'choice',
        group: 'voice',
        writable: 'browser',
        options: [
          { value: 'inherited', label: 'Inherited model' },
          { value: 'alternative', label: 'Alternative model' },
        ],
      },
    ],
  },
};

const profile = () => {
  const value = effectiveConfig([], false).values.profile;
  value.live = { adapter: 'fixture', adapters: { fixture: { model: 'inherited' } } };
  return value;
};

async function rejectsInput(pending: Promise<unknown>, message: string) {
  const error = await pending.catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(InputError);
  expect(error).toHaveProperty('message', message);
}

test.each(['ready', 'unavailable', 'unchecked'] as const)(
  'fixed model choices use a %s catalog and preserve the inherited model',
  async (status) => {
    const catalog: CatalogResult =
      status === 'ready' ? { status, models: ['alternative'] } : { status };
    const calls: [string, boolean][] = [];
    const models: ModelList = {
      forAdapter(adapter, read) {
        calls.push([adapter.descriptor.id, Boolean(read)]);
        return Promise.resolve({ model: catalog });
      },
      forDispatcher: () => Promise.resolve({ status: 'unchecked' }),
      forText: () => Promise.resolve({ status: 'unchecked' }),
    };
    const definitions = new Map([['fixture', definition]]);
    for (const model of ['inherited', 'alternative'])
      await validateChanges(
        [['fixture', { configVersion: 1, values: { model } }]],
        definitions,
        models,
        profile(),
        false,
      );
    expect(calls).toEqual([
      ['fixture', false],
      ['fixture', false],
    ]);
    if (catalog.status === 'ready') {
      models.forAdapter = () => Promise.resolve({ model: { ...catalog, models: ['inherited'] } });
      await rejectsInput(
        validateChanges(
          [['fixture', { configVersion: 1, values: { model: 'alternative' } }]],
          definitions,
          models,
          profile(),
          true,
        ),
        'Unsupported browser model for fixture',
      );
    }
  },
);

test.each([
  ['missing', { configVersion: 1, values: {} }, 'Unknown Live adapter: missing'],
  ['fake', { configVersion: 2, values: {} }, 'Unsupported settings version for fake'],
  [
    'fake',
    { configVersion: 1, values: { delegation: 'client' } },
    'Invalid browser setting for fake: delegation',
  ],
  [
    'fake',
    { configVersion: 1, values: { secrets: 'credential' } },
    'Invalid browser setting for fake: secrets',
  ],
  [
    'fake',
    { configVersion: 1, values: { maxCostUsd: -1 } },
    'Invalid browser setting for fake: maxCostUsd',
  ],
] satisfies [string, AdapterSettingsBlock, string][])(
  'browser changes reject invalid input for %s with the original error',
  async (id, block, message) => {
    const models: ModelList = {
      forAdapter: () => Promise.reject(new Error('Invalid input must not request a catalog')),
      forDispatcher: () => Promise.resolve({ status: 'unchecked' }),
      forText: () => Promise.resolve({ status: 'unchecked' }),
    };
    await rejectsInput(
      validateChanges([[id, block]], new Map([['fake', fake]]), models, profile(), true),
      message,
    );
  },
);

test('required credential references block selection until the profile supplies them', () => {
  const registry = liveRegistry([
    {
      ...definition,
      descriptor: {
        ...definition.descriptor,
        secrets: [{ slot: 'api_key', label: 'API key', required: true }],
      },
    },
  ]);
  const target = profile();
  try {
    const issue =
      'Set the required credential references in [profile.live.adapters.fixture.secrets].';
    expect(selectionIssue(registry, target, 'fixture')).toBe(issue);
    expect(() => validateSelections(registry, target, [])).toThrow(
      `Unavailable Live adapter: fixture. ${issue}`,
    );
    target.live.adapters!['fixture']!.secrets = { api_key: 'env:FIXTURE_KEY' };
    expect(selectionIssue(registry, target, 'fixture')).toBeUndefined();
    expect(() => validateSelections(registry, target, [])).not.toThrow();
  } finally {
    registry.close();
  }
});

test('unexpected adapter selection errors produce a profile review issue', () => {
  const registry = liveRegistry([
    {
      ...definition,
      select() {
        throw new Error('Extension selection failed');
      },
    },
  ]);
  try {
    expect(selectionIssue(registry, profile(), 'fixture')).toBe(
      'Review [profile.live.adapters.fixture] in the profile.',
    );
  } finally {
    registry.close();
  }
});
