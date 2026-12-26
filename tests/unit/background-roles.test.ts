import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeLayer } from '../../packages/server/src/platform/runtime';
import { readWorkspaceSettings } from '../../packages/server/src/bootstrap/workspace-settings';
import { effectiveConfig, parseConfig } from '@ovh/core';
import type { RuntimeConfig } from '@ovh/core/contracts';
import {
  backgroundAccess,
  backgroundKey,
  summariesEnabled,
  summaryModelId,
  titlesEnabled,
} from '../../packages/server/src/bootstrap/background-roles';
import {
  applyModelRoles,
  updateModelRoles,
} from '../../packages/server/src/bootstrap/model-role-connections';

const profile = (adapter: string, extra: Partial<RuntimeConfig['profile']> = {}) => ({
  ...effectiveConfig([], false).values.profile,
  live: { adapter },
  ...extra,
});

const load = (settings: object) => () =>
  parseConfig({ config_version: 1, profile: settings as never });

test('an old profile names every line to change at once', () => {
  expect(
    load({
      conversation_title_model: 'text',
      summary: {
        adapter: 'responses',
        model: 'gpt-6-luna',
        api_key: 'env:OPENAI_API_KEY',
        store: true,
        intervalSeconds: 60,
      },
    }),
  ).toThrow(
    'Titles and summaries now use the provider in profile.live.adapter. ' +
      'Remove from [profile.summary]: adapter, model, api_key, store. ' +
      'Replace conversation_title_model = "text" with conversation_titles = true.',
  );
  expect(load({ conversation_title_model: 'summary' })).toThrow(
    'Replace conversation_title_model = "summary" with conversation_titles = true.',
  );
  expect(load({ conversation_title_model: 'off' })).toThrow(
    'Replace conversation_title_model = "off" with conversation_titles = false.',
  );
  // ovh setup wrote this line itself, so it keeps summaries off and the start goes on.
  for (const summary of [{ adapter: 'none' }, { adapter: 'none', enabled: false }])
    expect(load({ summary })().profile?.summary).toEqual({ enabled: false });
  expect(load({ summary: { adapter: 'none', enabled: true } })).toThrow(
    'Remove adapter = "none" from [profile.summary], or set enabled = false there.',
  );
  // Another old line next to it still stops the start, and only that line is named.
  expect(load({ summary: { adapter: 'none', model: 'gpt-6-luna' } })).toThrow(
    'profile.live.adapter. Remove from [profile.summary]: model.',
  );
  // "none" is also a reasoning effort, which must be named like any other value.
  expect(load({ summary: { reasoningEffort: 'none' } })).toThrow(
    'Remove from [profile.summary]: reasoningEffort.',
  );
  for (const key of [
    'credentialSource',
    'reasoningEffort',
    'networkIdleMs',
    'inputUsdPerMillion',
    'outputUsdPerMillion',
    'contextWindowTokens',
  ])
    expect(load({ summary: { [key]: 1 } })).toThrow(`Remove from [profile.summary]: ${key}.`);
  expect(
    load({
      conversation_titles: false,
      summary: { enabled: false, maxUsdPerHour: 1, maxOutputTokens: 100 },
    }),
  ).not.toThrow();
});

test('titles and summaries are on by default and each has one switch', () => {
  const base = profile('gpt-live');
  expect([titlesEnabled(base), summariesEnabled(base)]).toEqual([true, true]);
  expect(summaryModelId(base)).toBe('gpt-6-luna');
  expect(summaryModelId(profile('gemini-live'))).toBe('gemini-helium');
  expect(summaryModelId(profile('fake'))).toBe('fake');
  expect(summaryModelId(profile('other-live'))).toBeUndefined();
  const saved = updateModelRoles(base, undefined, { titles: false, summaries: false });
  const origins: Record<string, string> = {};
  applyModelRoles(base, saved, origins);
  expect([titlesEnabled(base), summariesEnabled(base)]).toEqual([false, false]);
  expect(summaryModelId(base)).toBeUndefined();
  expect(origins).toEqual({
    'profile.summary.enabled': 'browser-settings',
    'profile.conversation_titles': 'browser-settings',
  });
  expect(updateModelRoles(base, saved, { titles: null, summaries: null })).toEqual({});
});

test('titles and summaries read the voice provider key and no other', async () => {
  const names: string[] = [];
  const secrets = {
    home: '.',
    registry: new Map([
      [
        'env',
        {
          get: (name: string) => {
            names.push(name);
            return Promise.resolve(name === 'GEMINI_API_KEY' ? 'synthetic' : undefined);
          },
          set: () => Promise.resolve(),
        },
      ],
    ]),
  };
  const access = backgroundAccess(secrets);
  expect(await access(profile('gemini-live'))).toBe(true);
  expect(names).toEqual(['GEMINI_API_KEY']);
  expect(await access(profile('gpt-live'))).toBe(false);
  expect(await access(profile('fake'))).toBe(false);
  expect(backgroundKey(profile('fake'), secrets)).toBeUndefined();
});

test('imported working folder settings keep the message that names the lines', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-retired-import-'));
  const path = join(folder, 'settings.toml');
  try {
    writeLayer(path, {
      version: 1,
      plan: 'plan',
      source: 'profile',
      requiresTrust: false,
      layers: { global: { config_version: 1, profile: { conversation_title_model: 'off' } } },
      browser: {},
    });
    expect(() => readWorkspaceSettings(path)).toThrow(
      `conversation_titles = false. The lines are in ${path}.`,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
