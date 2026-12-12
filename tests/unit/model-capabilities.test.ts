import { expect, test } from 'bun:test';
import { sdkModelProvider } from '@ovh/agents';
import type { ModelConfig, ModelHttp } from '@ovh/core/contracts';
import { rejects } from '../rejections';

const signal = () => new AbortController().signal;
const config: ModelConfig = {
  adapter: 'openai-compatible',
  model: 'vendor/model',
  base_url: 'https://openrouter.ai/api/v1',
};
function provider(http: ModelHttp, extra: Partial<ModelConfig> = {}) {
  return sdkModelProvider({
    config: { ...config, ...extra },
    http,
    key: () => Promise.resolve(undefined),
  });
}

test('profile limits apply independently of OpenRouter routing metadata and prices', async () => {
  const urls: string[] = [];
  const model = provider(
    (url) => {
      urls.push(url instanceof Request ? url.url : url.toString());
      return Promise.resolve(
        Response.json({
          data: [
            { id: 'vendor/other', context_length: 1 },
            {
              id: 'vendor/model',
              context_length: 1000000,
              top_provider: { context_length: 900000, max_completion_tokens: 64000 },
              pricing: { prompt: '0.000001', completion: '0' },
            },
          ],
        }),
      );
    },
    { context_window_tokens: 8000, max_output_tokens: 2000 },
  );
  expect(await model.capabilities!(signal())).toEqual({
    contextWindowTokens: 8000,
    maxOutputTokens: 2000,
    inputCostPerToken: 0.000001,
    outputCostPerToken: 0,
  });
  expect(urls).toEqual(['https://openrouter.ai/api/v1/models']);
});

test('catalog context fallback, unknown model and malformed metadata never invent limits', async () => {
  for (const body of [
    { data: [{ id: 'vendor/model', context_length: 50000, top_provider: {} }] },
    { data: [{ id: 'other', context_length: 50000 }] },
    {
      data: [
        { id: 'vendor/model', context_length: -1, pricing: { prompt: 'bad', completion: '-1' } },
      ],
    },
    {},
    { data: 'invalid' },
  ]) {
    const result = await provider(() => Promise.resolve(Response.json(body))).capabilities!(
      signal(),
    );
    if (
      'data' in body &&
      Array.isArray(body.data) &&
      body.data[0]?.id === 'vendor/model' &&
      'context_length' in body.data[0] &&
      body.data[0].context_length === 50000
    )
      expect(result.contextWindowTokens).toBe(50000);
    else expect(result.warning).toContain('unknown');
  }
  for (const http of [
    () => Promise.resolve(new Response('', { status: 503 })),
    () => Promise.reject(new Error('offline')),
  ]) {
    expect(
      await provider(http, {
        context_window_tokens: 32000,
        max_output_tokens: 8000,
        input_cost_per_token: 0,
        output_cost_per_token: 0.001,
      }).capabilities!(signal()),
    ).toEqual({
      contextWindowTokens: 32000,
      maxOutputTokens: 8000,
      inputCostPerToken: 0,
      outputCostPerToken: 0.001,
    });
  }
});

test('direct providers and arbitrary compatible origins use profile or warning without metadata requests', async () => {
  for (const extra of [
    { adapter: 'anthropic', base_url: 'https://api.anthropic.com/v1' },
    { adapter: 'openai', base_url: 'https://api.openai.com/v1' },
    { base_url: 'http://localhost:8000/v1' },
    { base_url: 'https://openrouter.ai/other' },
  ]) {
    const model = provider(() => {
      throw new Error('must not fetch');
    }, extra);
    expect((await model.capabilities!(signal())).warning).toContain('unknown');
  }
  const model = sdkModelProvider({
    config: { adapter: 'openai', model: 'test', context_window_tokens: 128000 },
    http: () => Promise.reject(new Error('must not fetch')),
    key: () => Promise.resolve('fixture'),
  });
  expect(await model.capabilities!(signal())).toEqual({ contextWindowTokens: 128000 });
});

test('metadata cancellation remains cancellation', async () => {
  const controller = new AbortController();
  controller.abort();
  await rejects(
    provider(() => Promise.reject(new Error('aborted'))).capabilities!(controller.signal),
    'abort',
  );
});

test('model catalog is shared per HTTP port for one hour and refreshed after expiry', async () => {
  const { modelCapabilities } = await import('../../packages/agents/src/model-capabilities');
  let requests = 0;
  let now = 0;
  const http: ModelHttp = () => {
    requests++;
    return Promise.resolve(
      Response.json({
        data: [
          { id: 'vendor/model', context_length: requests * 10000 },
          { id: 'vendor/second', context_length: 200000 },
        ],
      }),
    );
  };
  expect((await modelCapabilities(config, http, signal(), () => now)).contextWindowTokens).toBe(
    10000,
  );
  now = 3599999;
  expect(
    (await modelCapabilities({ ...config, model: 'vendor/second' }, http, signal(), () => now))
      .contextWindowTokens,
  ).toBe(200000);
  expect(requests).toBe(1);
  now = 3600000;
  expect((await modelCapabilities(config, http, signal(), () => now)).contextWindowTokens).toBe(
    20000,
  );
  expect(requests).toBe(2);
});
