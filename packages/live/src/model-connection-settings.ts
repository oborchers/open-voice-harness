import type { ModelConfig } from '@ovh/core/contracts';
import { geminiTextModels } from './gemini-models';
import { responsesEfforts, responsesModels } from './responses-models';

function hasResponsesChoices(config: ModelConfig) {
  return (
    config.adapter === 'openai' &&
    config.api !== 'chat-completions' &&
    (!config.base_url || /^https:\/\/api\.openai\.com\/v1\/?$/.test(config.base_url))
  );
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
