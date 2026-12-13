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
