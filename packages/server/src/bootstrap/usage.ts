import { usageReport } from '@ovh/core';
import type { Store, UsageMeasure, UsageOwner } from '@ovh/core';
import type { ModelUsageObserver, SessionId } from '@ovh/core/contracts';
import { configuration, type LaunchOptions } from './configuration';
import { readDatabase } from '../platform/database';
import { identity } from '../platform/runtime';

export function modelUsage(
  store: Store,
  owner: Omit<UsageOwner, 'payer' | 'provider' | 'model'>,
): (config: { adapter: string; model: string }) => ModelUsageObserver {
  return (config) => (credentialed) => {
    const id = identity.next('usage');
    const payer =
      credentialed && owner.executionRoute === 'direct_model_api' ? 'operator' : 'unknown';
    store.usage.record(
      id,
      { ...owner, payer, provider: config.adapter, model: config.model },
      {
        requests: 1,
        gap: 'model_usage_unconfirmed',
      },
    );
    return (usage) => {
      if (Object.keys(usage).length) store.usage.resolve(id, usage);
    };
  };
}

export function toolUsage(
  { store, sessionId }: { store: Store; sessionId: SessionId },
  provider: string,
  reference: string,
): (usage?: UsageMeasure) => void {
  const id = identity.next('usage');
  const owner: UsageOwner = {
    source: 'tool',
    payer: 'operator',
    executionRoute: 'direct_model_api',
    sessionId,
    provider,
    reference,
    ...(provider === 'exa' ? { priceSource: 'Exa search response estimate' } : {}),
  };
  store.usage.record(id, owner, { requests: 1, gap: 'tool_usage_unconfirmed' });
  return (usage) =>
    store.usage.resolve(id, {
      ...usage,
      ...(usage?.usd === undefined ? { gap: 'tool_amount_unavailable' } : {}),
    });
}

export function readUsage(
  options: LaunchOptions,
  input: { from: string; until: string; offset: number },
) {
  const from = usageTime(input.from);
  const until = usageTime(input.until);
  if (from >= until) throw new Error('Usage --from must precede --until');
  if (!Number.isSafeInteger(input.offset) || input.offset < 0)
    throw new Error('Usage --offset must be a nonnegative integer');
  const range = { from, until, offset: input.offset };
  const path = configuration(options).statePath;
  return readDatabase(path, (db) => usageReport(db, range)) ?? usageReport(undefined, range);
}

function usageTime(value: string): string {
  const time = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(time))
    throw new Error('Usage times must be ISO timestamps with a time zone');
  return new Date(time).toISOString();
}
