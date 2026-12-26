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
import { applyModelRoles, updateModelRoles } from '../../packages/server/src/bootstrap/model-roles';

const profile = (adapter: string, extra: Partial<RuntimeConfig['profile']> = {}) => ({
  ...effectiveConfig([], false).values.profile,
  live: { adapter },
  ...extra,
});

function load(settings: object) {
  const hints: string[] = [];
  const config = parseConfig({ config_version: 1, profile: settings as never }, (hint) =>
    hints.push(hint),
  );
  return { profile: config.profile, hints: hints.join(' ') };
}

test('a profile of v0.14.0 starts, and its old model lines are ignored with a hint', () => {
  const { profile, hints } = load({
    conversation_title_model: 'text',
    dispatcher: { adapter: 'openai', model: 'gpt-6-luna', api_key: 'env:OPENAI_API_KEY' },
    summary: {
      adapter: 'responses',
      model: 'gpt-6-luna',
      api_key: 'env:OPENAI_API_KEY',
      store: true,
      intervalSeconds: 60,
    },
  });
  expect(profile).toEqual({ summary: { intervalSeconds: 60 } });
  expect(hints).toContain('Ignoring [profile.dispatcher].');
  expect(hints).toContain('now answers typed messages');
  expect(hints).toContain('Ignoring adapter, model, api_key, store in [profile.summary].');
  expect(hints).toContain('Ignoring conversation_title_model. Titles now use the voice provider.');
  expect(hints).not.toContain('OPENAI_API_KEY');
  for (const key of [
    'credentialSource',
    'reasoningEffort',
    'networkIdleMs',
    'inputUsdPerMillion',
    'outputUsdPerMillion',
    'contextWindowTokens',
  ])
    expect(load({ summary: { [key]: 1 } }).profile?.summary).toEqual({});
});

test('reading old title and summary lines never turns on what was off', () => {
  const dispatcher = { adapter: 'openai', model: 'gpt-6-luna' };
  const summarizer = { adapter: 'responses' };
  for (const settings of [
    { conversation_title_model: 'off', dispatcher, summary: summarizer },
    { conversation_title_model: 'text' },
    { conversation_title_model: 'text', summary: summarizer },
    { conversation_title_model: 'summary', dispatcher },
    { conversation_title_model: 'summary', summary: { adapter: 'none' } },
  ]) {
    const { profile, hints } = load(settings);
    expect(profile?.conversation_titles).toBe(false);
    expect(hints).toContain('as conversation_titles = false');
  }
  expect(
    load({ conversation_title_model: 'summary', summary: summarizer }).profile,
  ).not.toHaveProperty('conversation_titles');
  // A line in the new form wins over the old one.
  expect(
    load({ conversation_title_model: 'off', conversation_titles: true }).profile
      ?.conversation_titles,
  ).toBe(true);
  // ovh setup wrote adapter = "none" itself, also next to enabled = true.
  for (const summary of [
    { adapter: 'none' },
    { adapter: 'none', enabled: false },
    { adapter: 'none', enabled: true },
  ]) {
    const { profile, hints } = load({ summary });
    expect(profile?.summary).toEqual({ enabled: false });
    expect(hints).toContain('as enabled = false');
  }
  const current = load({ conversation_titles: false, summary: { enabled: false } });
  expect(current.hints).toBe('');
});

test('titles and summaries are on by default and each has one switch', () => {
  const base = profile('gpt-live');
  expect([titlesEnabled(base), summariesEnabled(base)]).toEqual([true, true]);
  expect(summaryModelId(base)).toBe('gpt-6-luna');
  expect(summaryModelId(profile('gemini-live'))).toBe('gemini-helium');
  expect(summaryModelId(profile('fake'))).toBe('fake');
  expect(summaryModelId(profile('other-live'))).toBeUndefined();
  const saved = updateModelRoles(undefined, { titles: false, summaries: false });
  const origins: Record<string, string> = {};
  applyModelRoles(base, saved, origins);
  expect([titlesEnabled(base), summariesEnabled(base)]).toEqual([false, false]);
  expect(summaryModelId(base)).toBeUndefined();
  expect(origins).toEqual({
    'profile.summary.enabled': 'browser-settings',
    'profile.conversation_titles': 'browser-settings',
  });
  expect(updateModelRoles(saved, { titles: null, summaries: null })).toEqual({});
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

test('imported working folder settings with old lines load and give the hint', () => {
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
    const hints: string[] = [];
    const settings = readWorkspaceSettings(path, (hint) => hints.push(hint));
    expect(settings?.layers.global?.profile).toEqual({ conversation_titles: false });
    expect(hints).toHaveLength(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
