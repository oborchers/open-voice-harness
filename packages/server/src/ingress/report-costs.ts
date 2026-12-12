import type { Event, ReportConfig } from '@ovh/core/contracts';
import { eventData } from './report-data';

export interface ReportRate {
  model: string;
  usdPerMinute: number;
}

interface GenerationRate {
  seconds: number;
  rate: number | null;
  usageKnown: boolean;
  rateSource: string;
  adapter?: string;
  model?: string;
  priceVersion?: string;
  finalUsage?: true;
  tokenEstimatedUsd?: number;
  promptTokens?: number;
  responseTokens?: number;
  thoughtsTokens?: number;
}
function initialRate(config: ReportConfig, metadata?: ReportRate): GenerationRate {
  return {
    seconds: 0,
    usageKnown: false,
    rate:
      config.liveUsdPerMinute === undefined
        ? (metadata?.usdPerMinute ?? null)
        : config.liveUsdPerMinute,
    rateSource:
      config.liveUsdPerMinute === undefined && metadata ? 'assumed_model_rate' : 'profile_rate',
  };
}
function observeRate(
  item: GenerationRate,
  data: { [key: string]: unknown },
  metadata?: ReportRate,
): void {
  if (item.rateSource === 'assumed_model_rate' && data['model'] === metadata?.model)
    item.rateSource = 'adapter_metadata';
  if (typeof data['usdPerMinute'] === 'number') {
    item.rate = data['usdPerMinute'];
    item.rateSource = 'recorded';
  }
  if (typeof data['adapter'] === 'string') {
    item.adapter = data['adapter'];
    if (typeof data['model'] === 'string') item.model = data['model'];
    if (typeof data['priceVersion'] === 'string') item.priceVersion = data['priceVersion'];
    if (data['usdPerMinute'] === null) {
      item.rate = null;
      item.rateSource = 'unknown';
    }
  }
}

/** Usage seconds are cumulative per provider generation, including late close usage. */
export function reportCosts(events: Event[], config: ReportConfig = {}, metadata?: ReportRate) {
  const generations = new Map<number, GenerationRate>();
  let summaryUsd = 0;
  for (const e of events) {
    const d = eventData(e);
    if (
      e.type === 'connection.provider' ||
      e.type === 'provider.opened' ||
      e.type === 'live.usage'
    ) {
      const item = generations.get(e.providerGen) ?? initialRate(config, metadata);
      observeRate(item, d, metadata);
      if (e.type === 'live.usage' && typeof d['seconds'] === 'number') {
        item.seconds = Math.max(item.seconds, d['seconds']);
        item.usageKnown = true;
      }
      if (e.type === 'live.usage') {
        if (d['final'] === true) item.finalUsage = true;
        observeTokens(item, d);
      }
      generations.set(e.providerGen, item);
    }
    if (e.type === 'summary.updated' && typeof d['usd'] === 'number') summaryUsd += d['usd'];
  }
  const rows = [...generations].map(([providerGen, item]) => ({
    providerGen,
    ...item,
    rateSource:
      item.tokenEstimatedUsd !== undefined
        ? 'provider_token_usage'
        : item.rate === null
          ? 'unknown'
          : item.rateSource,
    estimatedUsd:
      item.tokenEstimatedUsd ??
      (item.rate === null || !item.usageKnown ? null : (item.seconds * item.rate) / 60),
  }));
  const known = rows.every((r) => r.estimatedUsd !== null);
  return {
    currency: 'USD',
    providerSeconds: rows.reduce((sum, r) => sum + r.seconds, 0),
    liveEstimatedUsd: known ? rows.reduce((sum, r) => sum + r.estimatedUsd!, 0) : null,
    summaryUsd,
    generations: rows,
    rateAssumptions: rows
      .filter((row) => row.rateSource === 'assumed_model_rate')
      .map((row) => ({
        providerGen: row.providerGen,
        model: metadata!.model,
        note: 'The current profile supplies this model and rate. This provider generation in the log does not confirm the same model.',
      })),
    note: 'Estimate from provider token usage or reported cumulative seconds and configured/recorded rates. Missing usage, backend tokens, tool costs and unknown outcomes are excluded. This is not an invoice or a complete total.',
  };
}

function observeTokens(item: GenerationRate, data: { [key: string]: unknown }): void {
  const details = data['details'] as { [key: string]: unknown } | undefined;
  const delta = details?.['estimatedTurnUsd'];
  if (!details || typeof delta !== 'number') return;
  for (const key of ['promptTokens', 'responseTokens', 'thoughtsTokens'] as const)
    if (typeof details[key] === 'number') item[key] = (item[key] ?? 0) + details[key];
  item.tokenEstimatedUsd = (item.tokenEstimatedUsd ?? 0) + delta;
  item.usageKnown = true;
  item.rateSource = 'provider_token_usage';
}
