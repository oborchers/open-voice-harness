import { sdkModelProvider, summaryDefaults } from '@ovh/live';
import type { Store } from '@ovh/core';
import type { ModelConfig, ModelHttp, RuntimeConfig } from '@ovh/core/contracts';
import { conversationTitles, type TitleModel } from '../ingress/conversation-titles';
import type { configuration } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import { dispatcherAccess, modelHttp } from '../platform/model';
import type { SecretOptions } from '../platform/secrets';
import { dispatcherSecrets, summarySecrets } from './secrets';
import { modelUsage } from './usage';

type Profile = RuntimeConfig['profile'];
const lunaContextTokens = 1_050_000;

function summaryTitleConfig(summary: NonNullable<Profile['summary']>): ModelConfig | undefined {
  if (summary.adapter !== 'responses') return;
  const model = summary.model ?? summaryDefaults.model;
  const luna = model === summaryDefaults.model;
  const window = summary.contextWindowTokens ?? (luna ? lunaContextTokens : undefined);
  const input =
    summary.inputUsdPerMillion ?? (luna ? summaryDefaults.inputUsdPerMillion : undefined);
  const output =
    summary.outputUsdPerMillion ?? (luna ? summaryDefaults.outputUsdPerMillion : undefined);
  if (input === undefined || output === undefined || window === undefined) return;
  return {
    adapter: 'openai',
    model,
    context_window_tokens: window,
    input_cost_per_token: input / 1_000_000,
    output_cost_per_token: output / 1_000_000,
    store: summary.store ?? false,
    ...(summary.reasoningEffort === undefined ? {} : { reasoning_effort: summary.reasoningEffort }),
    ...(summary.maxOutputTokens === undefined
      ? {}
      : { max_output_tokens: summary.maxOutputTokens }),
  };
}

function selectedModel(profile: Profile, secrets: SecretOptions) {
  if (profile.conversation_title_model === 'summary' && profile.summary) {
    const config = summaryTitleConfig(profile.summary);
    if (!config) return;
    return {
      config,
      key: summarySecrets(profile, secrets).resolve('api_key'),
      idle: profile.summary.networkIdleMs,
      hourly: profile.summary.maxUsdPerHour,
    };
  }
  if (profile.conversation_title_model === 'text' && profile.dispatcher) {
    const config = profile.dispatcher;
    const access = dispatcherAccess(config, dispatcherSecrets(profile, secrets).resolve);
    return { config, key: () => access.key() };
  }
}

/** Reuse the opted-in connection and price evidence. Do not query catalogs or retry inference. */
function titleModel(
  store: Store,
  profile: Profile,
  secrets: SecretOptions,
  http: ModelHttp = modelHttp,
): TitleModel | undefined {
  const selected = selectedModel(profile, secrets);
  if (!selected) return;
  const { config, idle, hourly } = selected;
  const {
    context_window_tokens: window,
    input_cost_per_token: input,
    output_cost_per_token: output,
  } = config;
  if (window === undefined || input === undefined || output === undefined) return;
  const cost = (inputTokens: number, outputTokens: number) =>
    inputTokens * input + outputTokens * output;
  return async (turn, sessionId, lifetime) => {
    const maxOutput = Math.min(config.max_output_tokens ?? Infinity, turn.maxOutputTokens!);
    // Upper-bound prompt tokens with serialized UTF-8 bytes plus SDK message framing.
    const maxInput = new TextEncoder().encode(JSON.stringify(turn)).length + 512;
    if (maxInput + maxOutput > window) return;
    let charge: number | undefined;
    let sent = false;
    const track = modelUsage(store, {
      source: 'title',
      sessionId,
      executionRoute: 'direct_model_api',
    })(config);
    const provider = sdkModelProvider({
      config: { ...config, stream: false },
      http,
      key: async () => selected.key(),
      maxRetries: 0,
      usage: (credentialed) => {
        if (!store.conversations.titles.pending(sessionId))
          throw new Error('Conversation already named');
        if (hourly !== undefined) {
          charge = store.conversation.reserve(cost(maxInput, maxOutput), hourly);
          if (charge === undefined) throw new Error('Title budget exhausted');
        }
        const settle = track(credentialed);
        sent = true;
        return settle;
      },
    });
    const signal = idle ? AbortSignal.any([lifetime, AbortSignal.timeout(idle)]) : lifetime;
    try {
      const result = await provider.turn(turn, signal);
      const measured = result.inputTokens !== undefined && result.outputTokens !== undefined;
      if (charge !== undefined && measured)
        store.conversation.settle(charge, cost(result.inputTokens!, result.outputTokens!));
      if (measured && result.finish === 'stop') return result.text;
    } finally {
      if (!sent && charge !== undefined) store.conversation.settle(charge, 0);
    }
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
      titleModel(store, profile, { home: loaded.home, ...ports.secrets }, ports.textModelHttp),
  );
}
