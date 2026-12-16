import { sdkModelProvider, summaryDefaults, summaryTextConfig } from '@ovh/live';
import type { Store } from '@ovh/core';
import type { ModelHttp, RuntimeConfig } from '@ovh/core/contracts';
import { conversationTitles, type TitleModel } from '../ingress/conversation-titles';
import type { configuration } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import { dispatcherAccess, modelHttp } from '../platform/model';
import type { SecretOptions } from '../platform/secrets';
import { dispatcherSecrets, summarySecrets, workspaceSecrets } from './secrets';
import { modelUsage } from './usage';
import { compatibleSummaryCredential, summaryConnection } from './summary-connection';

type Profile = RuntimeConfig['profile'];
function selectedModel(profile: Profile) {
  const summary = summaryConnection(profile);
  if (profile.conversation_title_model === 'summary' && summary) {
    if (summary.credentialSource && !compatibleSummaryCredential(profile, summary.credentialSource))
      return;
    const config = summaryTextConfig(summary);
    if (!config) return;
    return {
      config,
      reference: 'summary.api_key' as const,
      idle: summary.networkIdleMs,
      hourly: summary.maxUsdPerHour,
    };
  }
  if (profile.conversation_title_model === 'text' && profile.dispatcher)
    return { config: profile.dispatcher, reference: 'dispatcher.api_key' as const };
}

function titleConnection(profile: Profile) {
  const selected = selectedModel(profile);
  if (!selected) return;
  const evidence = titleModelEvidence(selected.config);
  if (evidence)
    return {
      ...selected,
      ...evidence,
      config: {
        ...selected.config,
        context_window_tokens: evidence.window,
        input_cost_per_token: evidence.input,
        output_cost_per_token: evidence.output,
      },
    };
}

export function titleModelEvidence(config: NonNullable<Profile['dispatcher']> | undefined) {
  if (!config) return;
  const verified =
    config.adapter === 'openai' &&
    config.api !== 'chat-completions' &&
    (!config.base_url || /^https:\/\/api\.openai\.com\/v1\/?$/.test(config.base_url)) &&
    config.model === summaryDefaults.model
      ? summaryTextConfig({ adapter: 'responses', model: config.model })
      : undefined;
  const {
    context_window_tokens: window,
    input_cost_per_token: input,
    output_cost_per_token: output,
  } = { ...verified, ...config };
  if (window === undefined || input === undefined || output === undefined) return;
  return { window, input, output };
}

export function titleCredentialReference(profile: Profile) {
  return titleConnection(profile)?.reference;
}

/** Reuse the opted-in connection and price evidence. Do not query catalogs or retry inference. */
function titleModel(
  store: Store,
  profile: Profile,
  secrets: SecretOptions,
  http: ModelHttp = modelHttp,
): TitleModel | undefined {
  const selected = titleConnection(profile);
  if (!selected) return;
  const { config, idle, hourly, reference, window, input, output } = selected;
  const dispatcher =
    reference === 'dispatcher.api_key'
      ? dispatcherAccess(config, dispatcherSecrets(profile, secrets).resolve)
      : undefined;
  const key = dispatcher
    ? () => dispatcher.key()
    : summarySecrets(profile, secrets).resolve('api_key');
  const cost = (inputTokens: number, outputTokens: number) =>
    inputTokens * input + outputTokens * output;
  return async (turn, sessionId, lifetime) => {
    const maxOutput = Math.min(config.max_output_tokens ?? Infinity, turn.maxOutputTokens!);
    // Upper-bound prompt tokens with serialized UTF-8 bytes plus SDK message framing.
    const maxInput = new TextEncoder().encode(JSON.stringify(turn)).length + 512;
    if (maxInput + maxOutput > window) return;
    let charge: number | undefined;
    const track = modelUsage(store, {
      source: 'title',
      sessionId,
      executionRoute: 'direct_model_api',
    })(config);
    const provider = sdkModelProvider({
      config: { ...config, stream: false },
      http,
      key: async () => key(),
      maxRetries: 0,
      usage: (credentialed) =>
        store.transaction(() => {
          if (!store.conversations.titles.pending(sessionId))
            throw new Error('Conversation already named');
          if (hourly !== undefined) {
            charge = store.conversation.reserve(cost(maxInput, maxOutput), hourly);
            if (charge === undefined) throw new Error('Title budget exhausted');
          }
          return track(credentialed);
        }),
    });
    const signal = idle ? AbortSignal.any([lifetime, AbortSignal.timeout(idle)]) : lifetime;
    const result = await provider.turn(turn, signal);
    const measured = result.inputTokens !== undefined && result.outputTokens !== undefined;
    if (charge !== undefined && measured)
      store.conversation.settle(charge, cost(result.inputTokens!, result.outputTokens!));
    if (measured && result.finish === 'stop') return result.text;
  };
}

export function configuredTitles(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  store: Store,
): () => void {
  return conversationTitles(
    store,
    loaded.cwd,
    () => loaded.config.values.profile,
    (profile) =>
      titleModel(store, profile, workspaceSecrets(loaded, ports.secrets), ports.textModelHttp),
  );
}
