import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { LiveEvent } from '@ovh/core/contracts';
import { VoiceLimits } from '../../packages/server/src/ingress/voice-limits';
import { resolvedLive } from '../live/configured-adapter';
import { harness } from './helpers';
import { virtualTime } from './time';

test('time and cost budgets apply across renewal, stop at their limit and ignore unlimited usage', () => {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const sessionId = store.create('/voice').id;
  const resolved = resolvedLive(effectiveConfig([], false).values.profile);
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
  const usage = (details: Extract<LiveEvent, { type: 'usage' }>['details']): LiveEvent => ({
    type: 'usage',
    providerGen: 1,
    seconds: null,
    details,
  });
  try {
    const unlimited = fixture();
    unlimited.open(unlimited.remaining());
    unlimited.usage(usage({ estimatedTurnUsd: 99 }));
    time.advance(3600_000);
    unlimited.close();
    expect(spend.usd).toBe(0);
    expect(stopped).toEqual([]);

    const token = fixture({ maxCostUsd: 2 });
    token.usage(usage('invalid'));
    token.usage(usage(null));
    token.usage(usage([]));
    token.usage(usage({ estimatedTurnUsd: 'invalid' }));
    token.usage(usage({ estimatedTurnUsd: 0 }));
    token.usage(usage({ estimatedTurnUsd: 1 }));
    expect(token.available()).toBe(true);
    token.usage(usage({ estimatedTurnUsd: 1 }));
    expect(token.available()).toBe(false);
    expect(stopped).toEqual(['cost_limit']);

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
