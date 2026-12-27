import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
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
