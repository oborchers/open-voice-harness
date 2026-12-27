import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { LiveModelCatalogPorts, RuntimeConfig } from '@ovh/core/contracts';
import { liveAdapterDefinitions } from '@ovh/live';
import {
  latestModelGeneration,
  listGeminiLiveModels,
  listGptLiveModels,
  listOpenAiModels,
  supportedResponsesModel,
} from '../../packages/live/src/model-catalogs';
import { responsesModel } from '../../packages/live/src/responses-models';
import geminiModelList from '../fixtures/gemini-model-list.json';
import { liveModels } from '../../packages/server/src/bootstrap/live-models';

const definitions = liveAdapterDefinitions();
const gpt = definitions.find(({ descriptor }) => descriptor.id === 'gpt-live')!;
const gemini = definitions.find(({ descriptor }) => descriptor.id === 'gemini-live')!;
const profile = () =>
  effectiveConfig(
    [
      {
        name: 'fixture',
        value: {
          config_version: 1,
          profile: {
            live: {
              adapter: 'gpt-live',
              adapters: {
                'gpt-live': { secrets: { api_key: 'env:VOICE' } },
                'gemini-live': { secrets: { api_key: 'env:GOOGLE' } },
              },
            },
          },
        },
      },
    ],
    false,
  ).values.profile;

function catalogFixture(
  get: LiveModelCatalogPorts['get'],
  input: RuntimeConfig['profile'] = profile(),
) {
  const keys = new Map([
    ['VOICE', 'voice-key'],
    ['GOOGLE', 'google-key'],
  ]);
  const models = liveModels(input, {
    home: '.',
    catalogGet: get,
    registry: new Map([
      [
        'env',
        {
          get: (name: string) => Promise.resolve(keys.get(name)),
          set: () => Promise.resolve(),
        },
      ],
    ]),
  });
  return { models, keys };
}

test('availability does not imply Responses capability and numeric majors keep all GPT-6 variants', async () => {
  const rows = [
    'gpt-4.1',
    'gpt-5.4',
    'gpt-6-luna',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.3-astra',
    'gpt-live-1.1',
    'gpt-9-transcribe',
    'gpt-6-unknown',
  ];
  const ports: LiveModelCatalogPorts = {
    secret: () => () => 'fixture',
    get: () => Promise.resolve({ data: rows.map((id) => ({ id })) }),
  };
  expect(await listOpenAiModels(ports)).toEqual(rows);
  expect(
    latestModelGeneration((await listOpenAiModels(ports)).filter(supportedResponsesModel)),
  ).toEqual(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  expect(await listGptLiveModels(ports)).toEqual(['gpt-live-1.1']);
  expect(latestModelGeneration([])).toEqual([]);
  expect(latestModelGeneration(['gemini-2.5-live', 'gemini-3.8-live', 'gemini-4-live'])).toEqual([
    'gemini-4-live',
  ]);
  expect(
    latestModelGeneration([
      'gemini-3.8-live',
      'gemini-4-live',
      'gemini-live-1',
      'gemini-live-duplex-1',
    ]),
  ).toEqual(['gemini-4-live', 'gemini-live-1']);
  expect(listOpenAiModels({ ...ports, get: () => Promise.resolve({}) })).rejects.toThrow('Invalid');
});

test('Gemini follows pages before grouping and removes purpose-incompatible models', async () => {
  const urls: string[] = [];
  const models = await listGeminiLiveModels({
    secret: () => () => 'fixture',
    async get(url, authorization) {
      expect(await authorization.secret()).toBe('fixture');
      expect(authorization.header).toBe('x-goog-api-key');
      urls.push(url);
      const names =
        urls.length === 1
          ? ['gemini-2.5-live', 'gemini-5-live-translate', 'gemini-transcribe-live-1']
          : ['gemini-6-live', 'gemini-6-live', 'gemini-4-live', 'gemini-robotics-er-live'];
      return {
        models: [
          ...names.map((name) => ({
            name: 'models/' + name,
            supportedGenerationMethods: ['bidiGenerateContent'],
          })),
          { name: 'models/gemini-8-text', supportedGenerationMethods: ['generateContent'] },
          { name: 'not/a/model', supportedGenerationMethods: ['bidiGenerateContent'] },
        ],
        ...(urls.length === 1 ? { nextPageToken: 'next & page' } : {}),
      };
    },
  });
  expect(urls).toHaveLength(2);
  expect(new URL(urls[1]!).searchParams.get('pageToken')).toBe('next & page');
  // Google lists gemini-4-live only for the removed WebSocket API.
  expect(models).toEqual(['gemini-2.5-live', 'gemini-6-live']);
  expect(latestModelGeneration(models)).toEqual(['gemini-6-live']);
  const ports = {
    secret: () => () => '',
    get: () => Promise.resolve({ models: [], nextPageToken: 'same' }),
  };
  expect(listGeminiLiveModels(ports)).rejects.toThrow('Repeated');
  expect(await listGeminiLiveModels({ ...ports, get: () => Promise.resolve({}) })).toEqual([]);
  expect(
    listGeminiLiveModels({ ...ports, get: () => Promise.resolve({ models: 'invalid' }) }),
  ).rejects.toThrow('Invalid');
});

test('Gemini Live offers the listed models documented for WebRTC, with or without methods', async () => {
  const get = () => Promise.resolve(geminiModelList);
  const listed = await listGeminiLiveModels({ secret: () => () => 'fixture', get });
  // A model entered by hand stays usable when Google lists it for a Live API.
  expect(listed).toContain('gemini-3.8-live');
  expect(listed).not.toContain('gemini-4-live');
  const { models } = catalogFixture(get);
  expect(await models.forAdapter(gemini, true)).toEqual({
    model: { status: 'ready', models: ['gemini-live-1', 'gemini-live-duplex-1'] },
  });
});

test('catalogs share an endpoint only with its actual credential and cache successful empty lists', async () => {
  const requests: { url: string; key: string }[] = [];
  const { models, keys } = catalogFixture(async (url, authorization) => {
    requests.push({ url, key: await authorization.secret() });
    return url.includes('googleapis') ? { models: [] } : { data: [] };
  });
  expect(await models.forText(gemini, false)).toEqual({ status: 'unchecked' });
  expect(requests).toHaveLength(0);
  const results = await Promise.all([
    models.forText(gemini, true),
    models.forText(gemini, true),
    models.forAdapter(gpt, true),
    models.forAdapter(gemini, true),
  ]);
  expect(results[0]).toEqual({ status: 'ready', models: [] });
  expect(results[1]).toEqual(results[0]);
  expect(requests.map(({ key }) => key).sort()).toEqual(['google-key', 'google-key', 'voice-key']);
  expect(await models.forText(gemini, true)).toEqual({ status: 'ready', models: [] });
  expect(requests).toHaveLength(3);
  keys.set('GOOGLE', 'replacement-key');
  expect(await models.forText(gemini, false)).toEqual({ status: 'unchecked' });
  await models.forText(gemini, true);
  expect(requests.at(-1)?.key).toBe('replacement-key');
  expect(requests).toHaveLength(4);
  expect(await models.forText(gpt, true)).toBeUndefined();
});

test('failure is distinct from empty and an explicit refresh retries without losing configured IDs', async () => {
  let failing = true;
  let calls = 0;
  const { models } = catalogFixture(() => {
    calls++;
    return failing
      ? Promise.reject(new Error('Unavailable'))
      : Promise.resolve({
          models: [
            { name: 'models/gemini-helium', supportedGenerationMethods: ['generateContent'] },
          ],
        });
  });
  expect(await models.forText(gemini, true)).toEqual({ status: 'unavailable' });
  expect(await models.forText(gemini, true)).toEqual({ status: 'unavailable' });
  expect(calls).toBe(1);
  failing = false;
  expect(await models.forText(gemini, 'refresh')).toEqual({
    status: 'ready',
    models: ['gemini-helium'],
  });
  expect(calls).toBe(2);
});

test('a late response from a rotated credential is discarded and a missing key stays local', async () => {
  let finish: (value: unknown) => void = () => {};
  const { models, keys } = catalogFixture(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = models.forText(gemini, true);
  for (let tick = 0; tick < 10; tick++) await Promise.resolve();
  keys.set('GOOGLE', 'new-key');
  finish({ models: [] });
  expect(await pending).toEqual({ status: 'unavailable' });
  let calls = 0;
  const local = catalogFixture(() => {
    calls++;
    return Promise.resolve({ data: [] });
  });
  local.keys.delete('GOOGLE');
  expect(await local.models.forAdapter(gemini, true)).toMatchObject({
    model: { status: 'unchecked' },
  });
  expect(calls).toBe(0);
});

test('the per-connection cache evicts old credentials after its bounded capacity', async () => {
  let calls = 0;
  const { models, keys } = catalogFixture(() => {
    calls++;
    return Promise.resolve({ models: [] });
  });
  for (let index = 0; index < 33; index++) {
    keys.set('GOOGLE', 'fixture-key-' + index);
    await models.forText(gemini, true);
  }
  keys.set('GOOGLE', 'fixture-key-0');
  await models.forText(gemini, true);
  expect(calls).toBe(34);
});

test('extension catalogs preserve their receiver and all declared credential slots', async () => {
  const input = profile();
  input.live.adapters!['extension'] = { secrets: { access: 'env:ACCESS', tenant: 'env:TENANT' } };
  const requests: string[] = [];
  const { models, keys } = catalogFixture(async (_url, authorization) => {
    requests.push(await authorization.secret());
    return {};
  }, input);
  keys.set('ACCESS', 'access-key');
  keys.set('TENANT', 'tenant-key');
  const extension = {
    ...gpt,
    descriptor: {
      ...gpt.descriptor,
      id: 'extension',
      secrets: [
        { slot: 'access', label: 'Access', required: true },
        { slot: 'tenant', label: 'Tenant', required: true },
      ],
    },
    async listModels(ports: LiveModelCatalogPorts) {
      expect(this.descriptor.id).toBe('extension');
      await ports.get('https://catalog.example.test/models', {
        header: 'Access',
        secret: ports.secret('access'),
      });
      return [await ports.secret('tenant')()];
    },
  };
  expect(await models.forAdapter(extension, true)).toMatchObject({
    model: { status: 'ready', models: ['tenant-key'] },
  });
  keys.set('TENANT', 'new-tenant-key');
  expect(await models.forAdapter(extension, true)).toMatchObject({
    model: { status: 'ready', models: ['new-tenant-key'] },
  });
  expect(requests).toEqual(['access-key', 'access-key']);
  const noSecrets = {
    ...extension,
    descriptor: { ...extension.descriptor, id: 'local-catalog', secrets: [] },
    listModels() {
      expect(this.descriptor.id).toBe('local-catalog');
      return Promise.resolve(['local-model']);
    },
  };
  expect(await models.forAdapter(noSecrets, true)).toMatchObject({
    model: { status: 'ready', models: ['local-model'] },
  });
});

test('newly discoverable GPT-6 variants use checked effort metadata independently of availability', () => {
  for (const id of ['gpt-6-astra', 'gpt-6.2-astra', 'gpt-6.1-sol']) {
    expect(supportedResponsesModel(id)).toBe(true);
    expect(responsesModel(id)?.efforts).not.toContain('none');
  }
  expect(responsesModel('gpt-6.2-astra')?.source).toBe(
    'https://developers.openai.com/api/docs/guides/deployment-checklist',
  );
  expect(responsesModel('gpt-6-sol')?.efforts).toContain('none');
  expect(responsesModel('gpt-6-sol')?.default).toBe('medium');
  expect(responsesModel('gpt-4.1')).toBeUndefined();
});
