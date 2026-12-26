import type { HostedTool, LiveAdapterInput, LiveDelegationSelection } from '@ovh/core/contracts';
import { gptConnectionOptions } from './adapter-settings';
import type { GptConnectionOptions } from './generated/provider-contracts';

export function responsesSelection(
  options: GptConnectionOptions,
): LiveDelegationSelection | undefined {
  const { backendModel, backendEffort, provider } = options;
  if (!backendModel) return;
  const effort = backendEffort ?? provider?.responses?.reasoning?.effort;
  return {
    model: backendModel,
    ...(effort && effort !== 'provider-default' ? { reasoningEffort: effort } : {}),
  };
}

export function responsesProviderSettings(connection: GptConnectionOptions) {
  const { hostedTools, reasoning, ...options } = connection.provider?.responses ?? {};
  const effort = responsesSelection(connection)?.reasoningEffort;
  const summary = reasoning?.summary;
  return {
    hostedTools,
    options: {
      ...options,
      ...(effort || summary
        ? { reasoning: { ...(summary ? { summary } : {}), ...(effort ? { effort } : {}) } }
        : {}),
    },
  };
}

export function liveProviderHostedTools(
  adapter: string,
  options: LiveAdapterInput['options'],
): readonly HostedTool[] {
  if (adapter !== 'gpt-live') return [];
  const connection = gptConnectionOptions(options);
  return responsesProviderSettings(connection).hostedTools ?? [];
}
