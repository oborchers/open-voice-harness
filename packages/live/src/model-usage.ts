import type { LanguageModelUsage } from 'ai';
import type { ModelConfig, ModelHttp, ModelUsageObserver } from '@ovh/core/contracts';
import { cachedModelRates, openRouter } from './model-capabilities';
import { number, object } from './protocol';
import { modelPrice } from './model-pricing';

export function trackModelUsage(
  config: ModelConfig,
  transport: ModelHttp,
  credentialed: boolean,
  observe: ModelUsageObserver | undefined,
  responses: boolean,
) {
  let settle: ReturnType<ModelUsageObserver> | undefined;
  const http: ModelHttp = (url, init) => {
    init?.signal?.throwIfAborted();
    settle = observe?.(credentialed);
    return transport(url, init);
  };
  const reportedAmount =
    observe && !responses && openRouter(config)
      ? (body: unknown) => {
          const usage = object(object(body)['usage']);
          const usd = number(usage['cost']);
          if (usd === undefined || usd < 0) return;
          const inputTokens = number(usage['prompt_tokens']);
          const outputTokens = number(usage['completion_tokens']);
          const totalTokens = number(usage['total_tokens']);
          settle?.({
            usd,
            ...(inputTokens === undefined ? {} : { inputTokens }),
            ...(outputTokens === undefined ? {} : { outputTokens }),
            ...(totalTokens === undefined ? {} : { totalTokens }),
          });
        }
      : undefined;
  return {
    reportedAmount,
    http: observe ? http : transport,
    finish(this: void, { usage }: { usage: LanguageModelUsage }) {
      if (!settle) return;
      const { inputTokens, outputTokens, totalTokens } = usage;
      const { inputCostPerToken, outputCostPerToken } = cachedModelRates(config, transport);
      const usd =
        inputTokens !== undefined &&
        outputTokens !== undefined &&
        inputCostPerToken !== undefined &&
        outputCostPerToken !== undefined
          ? inputTokens * inputCostPerToken + outputTokens * outputCostPerToken
          : undefined;
      const builtIn =
        listPriced(config) &&
        config.input_cost_per_token === undefined &&
        config.output_cost_per_token === undefined
          ? modelPrice(
              config.model,
              inputTokens,
              outputTokens,
              usage.inputTokenDetails.cacheReadTokens,
              usage.inputTokenDetails.cacheWriteTokens,
            )
          : undefined;
      settle({
        ...builtIn,
        ...(inputTokens === undefined ? {} : { inputTokens }),
        ...(outputTokens === undefined ? {} : { outputTokens }),
        ...(totalTokens === undefined ? {} : { totalTokens }),
        ...(usd === undefined ? {} : { usd, estimated: true }),
      });
    },
  };
}

/** Built-in list prices apply to the providers' own endpoints only. */
function listPriced({ adapter, base_url }: ModelConfig) {
  if (adapter === 'google') return !base_url;
  return (
    adapter === 'openai' &&
    (!base_url || base_url.replace(/\/$/, '') === 'https://api.openai.com/v1')
  );
}
