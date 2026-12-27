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

test('the lines that v0.14.0 wrote itself are read and never turn on what was off', () => {
  // ovh setup wrote adapter = "none", which a user may have set next to enabled = true.
  for (const summary of [
    { adapter: 'none' },
    { adapter: 'none', enabled: false },
    { adapter: 'none', enabled: true },
  ]) {
    const { profile, hints } = load({ summary });
    expect(profile?.summary).toEqual({ enabled: false });
    expect(hints).toContain('as enabled = false');
  }
  const targets = load({ voice_agent_targets: { claude: true } });
  expect(targets.profile).toEqual({});
  expect(targets.hints).toBe('Ignoring profile.voice_agent_targets. You can delete it.');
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
      layers: { global: { config_version: 1, profile: { summary: { adapter: 'none' } } } },
      browser: {},
    });
    const hints: string[] = [];
    const settings = readWorkspaceSettings(path, (hint) => hints.push(hint));
    expect(settings?.layers.global?.profile).toEqual({ summary: { enabled: false } });
    expect(hints).toHaveLength(1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
