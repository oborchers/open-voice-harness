import { readLiveUsage } from '@ovh/core';
import type { Event, LiveUsageModality, LiveUsageTokens, ReportConfig } from '@ovh/core/contracts';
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
  usageUnit?: string;
  finalUsage: boolean;
  reportedUsd?: number;
  estimate?: boolean;
  secondsKnown?: true;
  tokens?: LiveUsageTokens;
}
function initialRate(config: ReportConfig, metadata?: ReportRate): GenerationRate {
  return {
    seconds: 0,
    usageKnown: false,
    finalUsage: false,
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
    if (typeof data['usageUnit'] === 'string') item.usageUnit = data['usageUnit'];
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
      if (e.type === 'live.usage') observeUsage(item, d);
      generations.set(e.providerGen, item);
    }
    if (e.type === 'summary.updated' && typeof d['usd'] === 'number') summaryUsd += d['usd'];
  }
  const rows = [...generations].map(([providerGen, item]) => ({
    providerGen,
    ...item,
    rateSource:
      item.reportedUsd !== undefined
        ? 'reported_usage'
        : item.rate === null
          ? 'unknown'
          : item.rateSource,
    estimatedUsd: item.reportedUsd ?? (item.usageUnit === 'none' ? 0 : durationCost(item)),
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
    note: 'Costs use reported estimates or reported seconds and a recorded or configured rate. Check finalUsage for each generation. Backend tokens and tool costs are excluded.',
  };
}

function durationCost(item: GenerationRate): number | null {
  return item.rate === null || !item.secondsKnown ? null : (item.seconds * item.rate) / 60;
}

function observeUsage(item: GenerationRate, data: unknown): void {
  const usage = readLiveUsage(data);
  if (!usage) return;
  const delta = usage.reporting === 'delta';
  if (usage.seconds !== undefined) {
    item.secondsKnown = true;
    item.seconds = delta ? item.seconds + usage.seconds : Math.max(item.seconds, usage.seconds);
    item.usageKnown = true;
  }
  if (usage.tokens) {
    item.tokens = delta ? addTokens(item.tokens, usage.tokens) : usage.tokens;
    item.usageKnown = true;
  }
  if (usage.estimatedUsd !== undefined) {
    item.reportedUsd = delta ? (item.reportedUsd ?? 0) + usage.estimatedUsd : usage.estimatedUsd;
    item.usageKnown = true;
    item.estimate = usage.estimate;
  }
  if (usage.final) item.finalUsage = true;
}

function addTokens(total: LiveUsageTokens | undefined, delta: LiveUsageTokens): LiveUsageTokens {
  const add = (a: LiveUsageModality | undefined, b: LiveUsageModality) => ({
    text: (a?.text ?? 0) + b.text,
    audio: (a?.audio ?? 0) + b.audio,
  });
  return {
    input: add(total?.input, delta.input),
    output: add(total?.output, delta.output),
    thoughts: (total?.thoughts ?? 0) + delta.thoughts,
  };
}
