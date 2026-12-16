import type { RuntimeConfig, SummaryConfig, SummaryCredentialSource } from '@ovh/core/contracts';
import {
  hasResponsesChoices,
  summaryCredentialAdapter,
  summaryDefaults,
  summaryKeySlot,
  summaryTextConfig,
  textReasoningModels,
} from '@ovh/live';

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
  if (compatibleSummaryCredential(profile, 'voice'))
    return {
      adapter: 'responses',
      model: summaryDefaults.model,
      enabled: false,
      credentialSource: 'voice',
    };
}

export function compatibleSummaryCredential(
  profile: Profile,
  source: NonNullable<SummaryConfig['credentialSource']>,
): boolean {
  if (source === 'summary') return Boolean(profile.summary?.api_key);
  if (source === 'voice') return Boolean(summaryCredentialAdapter(profile));
  const dispatcher = profile.dispatcher;
  return Boolean(dispatcher && hasResponsesChoices(dispatcher) && dispatcher.api_key);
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
  if (
    profile.summary?.adapter === 'responses' &&
    (!profile.summary.credentialSource || profile.summary.credentialSource === 'summary')
  )
    sources.push('summary');
  if (compatibleSummaryCredential(profile, 'dispatcher')) sources.push('dispatcher');
  if (compatibleSummaryCredential(profile, 'voice')) sources.push('voice');
  return sources;
}

export function summaryWithSource(
  profile: Profile,
  source: SummaryCredentialSource,
  base: Profile = profile,
): Profile {
  const summary: SummaryConfig = { ...summaryConnection(profile)!, credentialSource: source };
  if (source === 'summary') {
    const original = base.summary;
    const separate =
      original?.adapter === 'responses' &&
      (!original.credentialSource || original.credentialSource === 'summary');
    const reference = separate
      ? (original.api_key ??
        (original.credentialSource ? undefined : `env:${summaryKeySlot.defaultEnv}`))
      : undefined;
    if (reference) summary.api_key = reference;
    else delete summary.api_key;
  }
  return { ...profile, summary };
}

export function summariesEnabled(profile: Profile): boolean {
  const config = profile.summary;
  return Boolean(config && config.adapter !== 'none' && config.enabled !== false);
}

export function summaryModelReady(profile: Profile): boolean {
  const config = summaryConnection(profile);
  if (!config || config.adapter === 'none') return false;
  if (config.credentialSource && !compatibleSummaryCredential(profile, config.credentialSource))
    return false;
  return config.adapter !== 'responses' || Boolean(summaryTextConfig(config));
}
