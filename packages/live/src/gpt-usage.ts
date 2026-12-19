import type { LiveEvent } from '@ovh/core/contracts';
import { gptLiveCapabilities, gptModelMetadata } from './gpt-capabilities';
import { number, object, text } from './protocol';

type UsageEvent = Extract<LiveEvent, { type: 'usage' }>;

export function withGptPriceVersion(usage: UsageEvent, model: string | undefined): UsageEvent {
  const price = gptModelMetadata(model ?? '').pricing;
  return price ? { ...usage, priceVersion: price.version } : usage;
}

export function gptUsage(
  event: Record<string, unknown>,
  providerGen: number,
  contextLimit?: number,
) {
  const window = object(event['context_window']);
  const used = number(window['used_tokens']);
  const measured = number(window['usage_ratio']);
  const ratio = measured ?? (used === undefined || !contextLimit ? undefined : used / contextLimit);
  const seconds = number(object(event['usage'])['seconds']);
  const remainingSeconds = number(object(object(event['limits'])['session'])['remaining_seconds']);
  const evidenceId = text(event['event_id']);
  const usage: UsageEvent = {
    type: 'usage',
    providerGen,
    reporting: 'cumulative',
    estimate: false,
    ...(evidenceId ? { evidenceId } : {}),
    ...(seconds === undefined ? {} : { seconds }),
    ...(remainingSeconds === undefined ? {} : { remainingSeconds }),
    ...(ratio === undefined ? {} : { contextUsageRatio: ratio }),
    ...(measured === undefined
      ? {}
      : {
          contextReading: {
            source: 'provider-measured',
            ratio: measured,
            limit: gptLiveCapabilities.contextLimit!,
          },
        }),
  };
  return { used, usage };
}

export function gptFinalUsage(event: Record<string, unknown>, providerGen: number) {
  const seconds = number(object(event['usage'])['seconds']);
  if (seconds === undefined) return;
  const evidenceId = text(event['event_id']);
  return {
    type: 'usage',
    providerGen,
    reporting: 'cumulative',
    seconds,
    estimate: false,
    final: true,
    ...(evidenceId ? { evidenceId } : {}),
  } as const;
}
