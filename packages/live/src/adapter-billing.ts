import type { LiveAdapterDescriptor, ResolvedLive } from '@ovh/core/contracts';
import { gptModelPrice } from './gpt-capabilities';

type Pricing = LiveAdapterDescriptor['usage']['pricing'];

function priceEvidence(
  pricing: Pricing,
  rate: number | undefined,
  modelPrice?: ReturnType<typeof gptModelPrice>,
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
): NonNullable<ResolvedLive['billing']> {
  const { id, usage, secrets, settings } = descriptor;
  const modelPrice = id === 'gpt-live' ? gptModelPrice(resolved.connection.model) : undefined;
  const known =
    !!modelPrice ||
    resolved.connection.model === settings.find(({ key }) => key === 'model')?.default;
  const rate = modelPrice?.activeUsdPerMinute ?? usage.pricing?.rates['activeUsdPerMinute'];
  return {
    adapter: id,
    unit: usage.unit,
    credentialed: secrets.length > 0,
    usageEstimateKnown: known,
    ...(known ? priceEvidence(usage.pricing, rate, modelPrice) : {}),
    usdPerMinute: usage.unit === 'none' ? 0 : (rate ?? null),
  };
}
