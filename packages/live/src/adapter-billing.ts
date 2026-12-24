import type { LiveAdapterDescriptor, ResolvedLive, LiveModelMetadata } from '@ovh/core/contracts';
import { isGeminiModel } from './gemini-models';

type Pricing = LiveAdapterDescriptor['usage']['pricing'];

function priceEvidence(
  pricing: Pricing,
  rate: number | undefined,
  modelPrice?: LiveModelMetadata['pricing'],
) {
  return {
    ...(rate === undefined ? {} : { usageUsdPerMinute: rate }),
    ...(pricing ? { priceVersion: modelPrice?.version ?? pricing.version } : {}),
    ...(pricing?.source ? { priceSource: modelPrice?.source ?? pricing.source } : {}),
  };
}

export function adapterBilling(
  descriptor: LiveAdapterDescriptor,
  resolved: ResolvedLive,
  metadata?: LiveModelMetadata,
): NonNullable<ResolvedLive['billing']> {
  const { id, usage, secrets, settings } = descriptor;
  const modelPrice = metadata?.pricing;
  const known =
    !!modelPrice ||
    (id === 'gemini-live' && isGeminiModel(resolved.connection.model)) ||
    resolved.connection.model === settings.find(({ key }) => key === 'model')?.default;
  const rate = modelPrice?.usdPerMinute ?? usage.pricing?.rates['activeUsdPerMinute'];
  return {
    adapter: id,
    unit: usage.unit,
    credentialed: secrets.length > 0,
    usageEstimateKnown: known,
    ...(known ? priceEvidence(usage.pricing, rate, modelPrice) : {}),
    usdPerMinute: usage.unit === 'none' ? 0 : (rate ?? null),
  };
}
