import { expect, test } from 'bun:test';
import type { ModelConfig } from '@ovh/core/contracts';
import { SearchProbeBudget } from '../live/web-search-probe-budget';
import { rejects } from '../rejections';

const model: ModelConfig = {
  adapter: 'openai-compatible',
  model: 'fixture',
  input_cost_per_token: 0.000001,
  output_cost_per_token: 0.000002,
};
test('paid probe reserves before transport, admits at most two bounded model requests and never exceeds its reservation ceiling', async () => {
  const budget = new SearchProbeBudget();
  budget.reserve(0.01);
  let requests = 0;
  const http = budget.modelHttp(model, () => {
    requests++;
    return Promise.resolve(Response.json({}));
  });
  const init = { method: 'POST', body: JSON.stringify({ max_tokens: 128, messages: ['test'] }) };
  await http('https://example.org', init);
  await http('https://example.org', init);
  await rejects(http('https://example.org', init), 'call limit');
  expect(requests).toBe(2);
  expect(budget.modelCalls).toBe(2);
  expect(budget.reservedUsd).toBeLessThan(0.1);
  const expensive = new SearchProbeBudget();
  expensive.reserve(0.099);
  const blocked = expensive.modelHttp(model, () => {
    requests++;
    return Promise.resolve(new Response());
  });
  await rejects(blocked('https://example.org', init), 'exceeds USD');
  expect(requests).toBe(2);
});
test('paid probe rejects unknown prices, unbounded requests and invalid reservations without contacting a model', async () => {
  const budget = new SearchProbeBudget();
  expect(() =>
    budget.modelHttp({ adapter: 'openai-compatible', model: 'fixture' }, () =>
      Promise.resolve(new Response()),
    ),
  ).toThrow('declared');
  for (const value of [-1, NaN, Infinity, 0.11])
    expect(() => budget.reserve(value)).toThrow('exceeds USD');
  const http = budget.modelHttp(model, () => {
    throw new Error('must never reach transport');
  });
  await rejects(http('https://example.org'), 'bounded model POST');
  for (const max_tokens of [undefined, 0, 257, 1.5])
    await rejects(
      http('https://example.org', { method: 'POST', body: JSON.stringify({ max_tokens }) }),
      'token bound',
    );
  expect(budget.modelCalls).toBe(0);
});
