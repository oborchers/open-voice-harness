import type { LiveDelegationSelection } from '@ovh/core/contracts';
import type { GptConnectionOptions } from './generated/provider-contracts';

export function responsesSelection(
  options: GptConnectionOptions,
): LiveDelegationSelection | undefined {
  const { backendModel, backendEffort, delegation, provider } = options;
  if (delegation === 'client' || !backendModel) return;
  const effort = backendEffort ?? provider?.responses?.reasoning?.effort;
  return {
    model: backendModel,
    ...(effort && effort !== 'provider-default' ? { reasoningEffort: effort } : {}),
  };
}

export function responsesReasoning(options: GptConnectionOptions) {
  const effort = responsesSelection(options)?.reasoningEffort;
  const summary = options.provider?.responses?.reasoning?.summary;
  return effort || summary
    ? { reasoning: { ...(summary ? { summary } : {}), ...(effort ? { effort } : {}) } }
    : {};
}
