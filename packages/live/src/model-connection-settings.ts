import type { JsonValue, ModelConfig } from '@ovh/core/contracts';
import { geminiTextModels } from './gemini-models';
import { responsesEfforts, responsesModels } from './responses-models';

const labels = new Map([
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google'],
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

/** Gemini models are only known on Google's own endpoint. */
function geminiEndpoint(config: ModelConfig) {
  return config.adapter === 'google' && !config.base_url;
}

export interface TextChoiceModel {
  id: string;
  label: string;
  efforts: readonly string[];
  default?: string;
}

/** The models a conversation can choose for typed replies on this connection. */
export function textChoiceModels(config: ModelConfig): readonly TextChoiceModel[] {
  if (geminiEndpoint(config)) return geminiTextModels;
  return hasResponsesChoices(config) ? responsesModels : [];
}

/** A saved choice made for the other provider does not apply to this connection. */
export function fitsTextProvider(config: ModelConfig, choice: { model?: string; effort?: string }) {
  const google = config.adapter === 'google';
  if (choice.model !== undefined && choice.model.startsWith('gemini-') !== google) return false;
  if (choice.effort === undefined) return true;
  if (geminiEndpoint(config))
    return geminiTextModels.some(({ efforts }) =>
      efforts.some((effort) => effort === choice.effort),
    );
  return (
    !hasResponsesChoices(config) || responsesEfforts.some((effort) => effort === choice.effort)
  );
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
