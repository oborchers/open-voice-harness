import { modelPrice, sdkModelProvider } from '@ovh/live';
import type { Store } from '@ovh/core';
import type { ModelHttp, RuntimeConfig } from '@ovh/core/contracts';
import { conversationTitles, type TitleModel } from '../ingress/conversation-titles';
import { modelHttp } from '../platform/model';
import type { SecretOptions } from '../platform/secrets';
import { backgroundKey, providerBackground, titlesEnabled } from './background-roles';
import type { configuration } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import { workspaceSecrets } from './secrets';
import { modelUsage } from './usage';

type Profile = RuntimeConfig['profile'];

/** One request on the voice provider's title model. It never retries. */
function titleModel(
  store: Store,
  profile: Profile,
  secrets: SecretOptions,
  http: ModelHttp = modelHttp,
): TitleModel | undefined {
  const background = providerBackground(profile);
  const key = backgroundKey(profile, secrets);
  if (!titlesEnabled(profile) || !background || !key) return;
  const { config, maxOutputTokens } = background.title;
  const hourly = profile.summary?.maxUsdPerHour;
  const cost = (input: number, output: number) => modelPrice(config.model, input, output)!.usd;
  return async (turn, sessionId, signal) => {
    const request = { ...turn, maxOutputTokens };
    // Upper-bound prompt tokens with serialized UTF-8 bytes plus SDK message framing.
    const maxInput = new TextEncoder().encode(JSON.stringify(request)).length + 512;
    let charge: number | undefined;
    const track = modelUsage(store, {
      source: 'title',
      sessionId,
      executionRoute: 'direct_model_api',
    })(config);
    const provider = sdkModelProvider({
      config,
      http,
      key: async () => key('api_key')(),
      maxRetries: 0,
      usage: (credentialed) =>
        store.transaction(() => {
          if (!store.conversations.titles.open(sessionId))
            throw new Error('Conversation was renamed or deleted');
          if (hourly !== undefined) {
            charge = store.conversation.reserve(cost(maxInput, maxOutputTokens), hourly);
            if (charge === undefined) throw new Error('Title budget exhausted');
          }
          return track(credentialed);
        }),
    });
    const result = await provider.turn(request, signal);
    const measured = result.inputTokens !== undefined && result.outputTokens !== undefined;
    if (charge !== undefined && measured)
      store.conversation.settle(charge, cost(result.inputTokens!, result.outputTokens!));
    // A finished answer is usable without token counts. Only the settlement needs them.
    if (result.finish === 'stop') return result.text;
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
