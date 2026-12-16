import { afterEach, expect, test } from 'bun:test';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

test('native catalogs expose latest suitable choices, save and reopen the exact ID without inference', async () => {
  const options = workspace(`
[profile]
prompt="Catalog fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
transport="websocket"
responsesModel="gpt-5.4"
[profile.live.adapters.gpt-live.secrets]
api_key="env:VOICE"
[profile.live.adapters.gemini-live.secrets]
api_key="env:GOOGLE"
[profile.dispatcher]
adapter="openai"
model="gpt-4.1"
api_key="env:TEXT"
`);
  let catalogCalls = 0;
  let voiceStarts = 0;
  let mode: 'mixed' | 'empty' | 'failure' = 'mixed';
  const start = () =>
    startTestRuntime(options, {
      secrets: {
        registry: new Map([
          [
            'env',
            {
              get: (name: string) => Promise.resolve('fixture-' + name),
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
      liveModelGet: (url) => {
        catalogCalls++;
        if (mode === 'failure') return Promise.reject(new Error('Unavailable'));
        if (url.includes('googleapis')) return Promise.resolve({ models: [] });
        const ids =
          mode === 'empty'
            ? []
            : [
                'gpt-4.1',
                'gpt-5.4',
                'gpt-6-luna',
                'gpt-6.1-terra',
                'gpt-6.2-sol',
                'gpt-6.3-astra',
                'gpt-6-sol',
                'gpt-live-1.1',
                'gpt-9-transcribe',
              ];
        return Promise.resolve({ data: ids.map((id) => ({ id })) });
      },
      liveSockets: {
        open() {
          voiceStarts++;
          throw new Error('Catalog inspection started voice');
        },
      },
      textModel: {
        turn: () => {
          throw new Error('Catalog inspection started inference');
        },
      },
    });
  let app = start();
  cleanup.push(() => app.close());
  const read = async (query: string, input?: LiveSettingsInput) => {
    const response = await fetch(new URL('/v1/settings/live' + query, app.url), {
      method: input ? 'PUT' : 'GET',
      headers: { Origin: new URL(app.url).origin, 'Content-Type': 'application/json' },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as LiveSettings;
  };
  await read('?catalog=false');
  expect(catalogCalls).toBe(0);
  const initial = await read('');
  const text = initial.modelRoles!.dispatcher!;
  expect(text.model).toBe('gpt-4.1');
  expect(text.choices.filter(({ available }) => available).map(({ model }) => model)).toEqual([
    'gpt-6-luna',
    'gpt-6-sol',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.3-astra',
  ]);
  expect(text.choices.find(({ model }) => model === 'gpt-4.1')?.available).toBe(false);
  expect(text.choices.find(({ model }) => model === 'gpt-6-sol')?.efforts).toBeUndefined();
  expect(text.choices.find(({ model }) => model === 'gpt-6.3-astra')?.titleEligible).toBe(false);
  const voice = initial.adapters.find(({ descriptor }) => descriptor.id === 'gpt-live')!;
  expect(
    voice.descriptor.settings
      .find(({ key }) => key === 'model')!
      .options!.map(({ value }) => value),
  ).toEqual(['gpt-live-1.1']);
  expect(
    voice.descriptor.settings
      .find(({ key }) => key === 'responsesModel')!
      .options!.map(({ value }) => value),
  ).not.toContain('gpt-5.4');
  const saved = await read('?catalog=false', {
    modelRoles: { dispatcher: { model: 'gpt-6-sol' } },
  });
  expect(saved.modelRoles!.dispatcher!.model).toBe('gpt-6-sol');
  expect(catalogCalls).toBe(3);
  app.close();
  app = start();
  expect((await read('?catalog=false')).modelRoles!.dispatcher!.model).toBe('gpt-6-sol');
  mode = 'empty';
  const empty = await read('?refresh=true');
  expect(empty.modelRoles!.dispatcher!.catalog).toBe('ready');
  expect(empty.modelRoles!.dispatcher!.choices.every(({ available }) => available === false)).toBe(
    true,
  );
  expect(
    empty.adapters
      .find(({ descriptor }) => descriptor.id === 'gpt-live')!
      .descriptor.settings.find(({ key }) => key === 'model')!.options,
  ).toBeUndefined();
  mode = 'failure';
  const failed = await read('?refresh=true');
  expect(failed.modelRoles!.dispatcher!.catalog).toBe('unavailable');
  expect(failed.modelRoles!.dispatcher!.model).toBe('gpt-6-sol');
  const unrelated = await read('?catalog=false', {
    adapters: {
      'gpt-live': {
        configVersion: 1,
        values: { voice: 'nuri', responsesModel: 'gpt-5.4' },
      },
    },
  });
  expect(unrelated.modelRoles!.dispatcher!.model).toBe('gpt-6-sol');
  expect(voiceStarts).toBe(0);
});

test('explicit refresh shares one OpenAI request across roles and ignores an unconfigured Google connection', async () => {
  const options = workspace(`
[profile]
prompt="Shared catalog fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="env:SHARED"
[profile.dispatcher]
adapter="openai"
model="gpt-6-luna"
api_key="env:SHARED"
[profile.summary]
adapter="responses"
api_key="env:SHARED"
`);
  let requests = 0;
  const app = startTestRuntime(options, {
    secrets: {
      registry: new Map([
        [
          'env',
          {
            get: (name: string) => Promise.resolve(name === 'SHARED' ? 'shared-key' : undefined),
            set: () => Promise.resolve(),
          },
        ],
      ]),
    },
    liveModelGet: (url) => {
      expect(url).toBe('https://api.openai.com/v1/models');
      requests++;
      return Promise.resolve({ data: [{ id: 'gpt-live-1.1' }, { id: 'gpt-6-luna' }] });
    },
  });
  cleanup.push(() => app.close());
  for (const refresh of [false, true]) {
    const response = await fetch(
      new URL('/v1/settings/live' + (refresh ? '?refresh=true' : ''), app.url),
    );
    expect(response.status).toBe(200);
    const settings = (await response.json()) as LiveSettings;
    expect(settings.modelRoles!.dispatcher!.catalog).toBe('ready');
    expect(settings.modelRoles!.summary!.catalog).toBe('ready');
    expect(
      settings.adapters.find(({ descriptor }) => descriptor.id === 'gemini-live')!.catalog,
    ).toBe('unchecked');
    expect(requests).toBe(refresh ? 2 : 1);
  }
});
