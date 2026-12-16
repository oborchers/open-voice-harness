import type { RuntimeConfig, SummaryConfig, SummaryCredentialSource } from '@ovh/core/contracts';
import { summaryDefaults, textReasoningModels } from '@ovh/live';

type Profile = RuntimeConfig['profile'];

/** A connection is available without opting into background model work. */
export function summaryConnection(profile: Profile): SummaryConfig | undefined {
  const configured = profile.summary;
  if (configured && configured.adapter !== 'none') return configured;
  if (compatibleSummaryCredential(profile, 'dispatcher'))
    return {
      adapter: 'responses',
      model: summaryDefaults.model,
      enabled: false,
      credentialSource: 'dispatcher',
    };
  if (compatibleSummaryCredential(profile, 'live-gpt'))
    return {
      adapter: 'responses',
      model: summaryDefaults.model,
      enabled: false,
      credentialSource: 'live-gpt',
    };
}

export function compatibleSummaryCredential(
  profile: Profile,
  source: NonNullable<SummaryConfig['credentialSource']>,
): boolean {
  if (source === 'live-gpt')
    return Boolean(profile.live.adapter === 'gpt-live' || profile.live.adapters?.['gpt-live']);
  const dispatcher = profile.dispatcher;
  return Boolean(
    dispatcher?.adapter === 'openai' &&
    dispatcher.api !== 'chat-completions' &&
    (!dispatcher.base_url || /^https:\/\/api\.openai\.com\/v1\/?$/.test(dispatcher.base_url)) &&
    dispatcher.api_key,
  );
}

/** Reuse evidence only for the same provider, endpoint and exact model ID. */
export function summaryModelEvidence(profile: Profile, model: string) {
  const dispatcher = profile.dispatcher;
  if (!compatibleSummaryCredential(profile, 'dispatcher') || dispatcher?.model !== model) return;
  if (!textReasoningModels(dispatcher).some(({ id }) => id === model)) return;
  const { context_window_tokens, input_cost_per_token, output_cost_per_token } = dispatcher;
  if (
    context_window_tokens === undefined ||
    input_cost_per_token === undefined ||
    output_cost_per_token === undefined
  )
    return;
  return {
    contextWindowTokens: context_window_tokens,
    inputUsdPerMillion: input_cost_per_token * 1_000_000,
    outputUsdPerMillion: output_cost_per_token * 1_000_000,
  };
}

export function summaryCredentialSources(profile: Profile): SummaryCredentialSource[] {
  const sources: SummaryCredentialSource[] = [];
  if (profile.summary?.adapter === 'responses' && !profile.summary.credentialSource)
    sources.push('summary');
  if (compatibleSummaryCredential(profile, 'dispatcher')) sources.push('dispatcher');
  if (compatibleSummaryCredential(profile, 'live-gpt')) sources.push('live-gpt');
  return sources;
}

export function summaryWithSource(profile: Profile, source: SummaryCredentialSource): Profile {
  const summary = { ...summaryConnection(profile)! };
  if (source === 'summary') delete summary.credentialSource;
  else summary.credentialSource = source;
  return { ...profile, summary };
}

export function summariesEnabled(profile: Profile): boolean {
  const config = profile.summary;
  return Boolean(config && config.adapter !== 'none' && config.enabled !== false);
}
