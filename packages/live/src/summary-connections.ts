import type { ModelConfig, RuntimeConfig } from '@ovh/core/contracts';
import { gptDescriptor } from './adapter-descriptors';
import { hasResponsesChoices } from './model-connection-settings';
import { summaryDefaults, summaryTextConfig } from './summary';

/** Only native voice credentials compatible with the summary endpoint qualify. */
export function summaryCredentialAdapter(profile: RuntimeConfig['profile']) {
  return profile.live.adapter === gptDescriptor.id || profile.live.adapters?.[gptDescriptor.id]
    ? gptDescriptor
    : undefined;
}

/** Built-in evidence applies only to the same native provider, endpoint and model. */
export function nativeSummaryModelConfig(config: ModelConfig): ModelConfig {
  if (!hasResponsesChoices(config) || config.model !== summaryDefaults.model) return config;
  const evidence = summaryTextConfig({ adapter: 'responses', model: config.model })!;
  return {
    context_window_tokens: evidence.context_window_tokens,
    input_cost_per_token: evidence.input_cost_per_token,
    output_cost_per_token: evidence.output_cost_per_token,
    ...config,
  };
}
