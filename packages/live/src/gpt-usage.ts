import type { LiveEvent } from '@ovh/core/contracts';
import { gptLiveCapabilities, gptPriceVersion } from './gpt-capabilities';
import { number, object } from './protocol';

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
  const usage: Extract<LiveEvent, { type: 'usage' }> = {
    type: 'usage',
    providerGen,
    reporting: 'cumulative',
    estimate: false,
    priceVersion: gptPriceVersion,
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
