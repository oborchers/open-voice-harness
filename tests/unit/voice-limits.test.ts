import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
const fakeConfig = () =>
  effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
import type { LiveEvent } from '@ovh/core/contracts';
import { VoiceLimits } from '../../packages/server/src/ingress/voice-limits';
import { resolvedLive } from '../live/configured-adapter';
import { GeminiUsage } from '../../packages/live/src/gemini-usage';
import { harness } from './helpers';
import { virtualTime } from './time';

test('time and cost budgets apply across renewal, stop at their limit and ignore unlimited usage', () => {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const sessionId = store.create('/voice').id;
  const resolved = resolvedLive(fakeConfig().values.profile);
  const spend = { usd: 0 };
  const stopped: string[] = [];
  const fixture = (limits: Partial<typeof resolved> = {}, cost = spend) =>
    new VoiceLimits(
      {
        store,
        sessionId,
        scheduler: time.scheduler,
        resolved: { ...resolved, ...limits },
        spend: cost,
      },
      (reason) => stopped.push(reason),
    );
  const usage = (
    estimatedUsd?: number,
    reporting: 'delta' | 'cumulative' = 'delta',
  ): LiveEvent => ({
    type: 'usage',
    providerGen: 1,
    reporting,
    estimate: true,
    ...(estimatedUsd === undefined ? {} : { estimatedUsd }),
  });
  try {
    const unlimited = fixture();
    unlimited.open(unlimited.remaining());
    unlimited.usage(usage(99));
    time.advance(3600_000);
    unlimited.close();
    expect(spend.usd).toBe(0);
    expect(stopped).toEqual([]);

    const token = fixture({ maxCostUsd: 2 });
    token.usage(usage());
    token.usage(usage(Number.NaN));
    token.usage(usage(0));
    token.usage(usage(1));
    expect(token.available()).toBe(true);
    token.usage(usage(1));
    expect(token.available()).toBe(false);
    expect(stopped).toEqual(['cost_limit']);

    // A cached long call stays under its limit: 0.072 USD instead of 0.3 USD uncached.
    const cached = fixture({ maxCostUsd: 0.08 }, { usd: 0 });
    cached.usage({
      type: 'usage',
      providerGen: 1,
      ...new GeminiUsage().report(
        {
          total_input_tokens: 100000,
          total_cached_tokens: 80000,
          input_tokens_by_modality: [{ modality: 'audio', tokens: 100000 }],
          cached_tokens_by_modality: [{ modality: 'audio', tokens: 80000 }],
        },
        'gemini-live-1',
      )!,
    });
    expect(cached.available()).toBe(true);
    expect(stopped).toEqual(['cost_limit']);

    const cumulativeSpend = { usd: 0 };
    const cumulative = fixture({ maxCostUsd: 10 }, cumulativeSpend);
    cumulative.open(Infinity);
    cumulative.usage(usage(1, 'cumulative'));
    cumulative.usage(usage(1, 'cumulative'));
    cumulative.usage(usage(3, 'cumulative'));
    expect(cumulativeSpend.usd).toBe(3);
    cumulative.close();

    const fresh = { usd: 0 };
    const seconds = fixture(
      { maxCostUsd: 1, billing: { adapter: 'fixture', usdPerMinute: 60 } },
      fresh,
    );
    seconds.open(seconds.remaining());
    time.advance(500);
    seconds.close();
    expect(fresh.usd).toBeCloseTo(0.5);
    seconds.open(seconds.remaining());
    time.advance(500);
    seconds.close();
    expect(fresh.usd).toBeCloseTo(1);
    expect(stopped).toEqual(['cost_limit', 'cost_limit']);

    const timeOnly = fixture({ maxSessionSeconds: 1 });
    timeOnly.open(1000);
    time.advance(1000);
    timeOnly.close();
    expect(stopped).toEqual(['cost_limit', 'cost_limit', 'limit']);
  } finally {
    store.close();
  }
});
