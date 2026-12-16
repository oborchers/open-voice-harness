import type { JsonValue, ModelConfig } from '@ovh/core/contracts';
import { responsesModels } from './responses-models';

const labels = new Map([
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['openai-compatible', 'OpenAI-compatible endpoint'],
]);

export function modelProviderLabel(adapter: string) {
  return labels.get(adapter) ?? adapter;
}

export function hasResponsesChoices(config: ModelConfig) {
  return (
    config.adapter === 'openai' &&
    config.api !== 'chat-completions' &&
    (!config.base_url || /^https:\/\/api\.openai\.com\/v1\/?$/.test(config.base_url))
  );
}

export function textReasoningModels(config?: ModelConfig) {
  return !config || hasResponsesChoices(config) ? responsesModels : [];
}

function object(value: JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

export function configuredTextEffort(config: ModelConfig) {
  if (config.adapter === 'anthropic') return;
  if (config.reasoning_effort !== undefined)
    return { value: config.reasoning_effort, key: 'reasoning_effort' };
  const options = config.provider_options;
  if (config.adapter === 'openai' || config.api === 'responses') {
    const value = object(options?.['openai'])?.['reasoningEffort'];
    if (typeof value === 'string') return { value, key: 'provider_options.openai.reasoningEffort' };
  } else {
    const value = object(object(options?.['compatible'])?.['reasoning'])?.['effort'];
    if (typeof value === 'string')
      return { value, key: 'provider_options.compatible.reasoning.effort' };
  }
}

/** An omitted effort must omit the SDK option as well as the portable field. */
export function replaceTextEffort(config: ModelConfig, effort: string | undefined) {
  delete config.reasoning_effort;
  const options = object(config.provider_options?.['openai']);
  if (options) delete options['reasoningEffort'];
  if (effort !== undefined) config.reasoning_effort = effort;
}
