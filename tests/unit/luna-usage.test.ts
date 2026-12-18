import { expect, test } from 'bun:test';
import { trackModelUsage } from '../../packages/live/src/model-usage';
import { observeDelegation } from '../../packages/live/src/gpt-accounting';
import type { DelegatedUsage } from '@ovh/core/contracts';

const usage = {
  inputTokens: 300_000,
  outputTokens: 1_000,
  totalTokens: 301_000,
  inputTokenDetails: { noCacheTokens: 200_000, cacheReadTokens: 100_000, cacheWriteTokens: 0 },
  outputTokenDetails: { textTokens: 500, reasoningTokens: 500 },
};

test('direct Luna text estimates include cache discounts and long-context rates', async () => {
  const receipts: unknown[] = [];
  const observed = trackModelUsage(
    { adapter: 'openai', model: 'gpt-6-luna' },
    () => Promise.resolve(new Response('{}')),
    true,
    () => (receipt) => {
      receipts.push(receipt);
    },
    true,
  );
  await observed.http('https://api.openai.com/v1/responses');
  observed.finish({ usage });
  expect(receipts[0]).toMatchObject({ usd: 0.04275, estimated: true, totalTokens: 301_000 });
});

test('delegated Luna responses price their final provider usage once it arrives', () => {
  const receipts: DelegatedUsage[] = [];
  const observe = observeDelegation((receipt) => {
    receipts.push(receipt);
  });
  observe(
    {
      type: 'response.event',
      event: {
        type: 'response.completed',
        response: {
          id: 'response-fixture',
          model: 'gpt-6-luna',
          usage: {
            input_tokens: 300_000,
            output_tokens: 1_000,
            total_tokens: 301_000,
            input_tokens_details: { cached_tokens: 100_000 },
          },
        },
      },
    },
    1,
  );
  expect(receipts[0]).toMatchObject({ usd: 0.04275, estimated: true, final: true });
});

test('Luna rates apply only to the official endpoint and preserve explicit rates', async () => {
  for (const [config, expected] of [
    [{ adapter: 'openai', model: 'gpt-6-luna', base_url: 'https://other.invalid/v1' }, undefined],
    [
      { adapter: 'openai-compatible', model: 'gpt-6-luna', base_url: 'https://other.invalid/v1' },
      undefined,
    ],
    [
      { adapter: 'openai', model: 'gpt-6-luna', input_cost_per_token: 1, output_cost_per_token: 2 },
      302_000,
    ],
    [{ adapter: 'openai', model: 'other' }, undefined],
  ] as const) {
    const receipts: { usd?: number }[] = [];
    const observed = trackModelUsage(
      config,
      () => Promise.resolve(new Response('{}')),
      true,
      () => (receipt) => {
        receipts.push(receipt);
      },
      true,
    );
    await observed.http('https://fixture.invalid');
    observed.finish({ usage });
    expect(receipts[0]?.usd).toBe(expected);
  }
});

test('Luna rates distinguish the long-context boundary and unknown usage', async () => {
  const { lunaPrice } = await import('../../packages/live/src/openai-pricing');
  expect(lunaPrice('gpt-6-luna', 272_000, 1_000)?.usd).toBeCloseTo(0.0277, 10);
  expect(lunaPrice('gpt-6-luna', 272_001, 1_000)?.usd).toBeCloseTo(0.0551502, 10);
  expect(lunaPrice('gpt-6-luna', 100, 10, 20, 10)?.usd).toBeCloseTo(0.00001345, 10);
  expect(lunaPrice('gpt-6-luna', 0, 0)?.usd).toBe(0);
  expect(lunaPrice('gpt-6-luna', undefined, 0)).toBeUndefined();
  expect(lunaPrice('gpt-6-luna', 0, undefined)).toBeUndefined();
  expect(lunaPrice('gpt-6-luna', -1, 0)).toBeUndefined();
  expect(lunaPrice('gpt-6-luna', 1, 0, 2)).toBeUndefined();
});
