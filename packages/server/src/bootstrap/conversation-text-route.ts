import type { Store } from '@ovh/core';
import type { ModelHttp, RuntimeConfig, SessionId, TypedMessageId } from '@ovh/core/contracts';
import type { LiveRegistry } from './live-registry';
import type { SecretOptions } from '../platform/secrets';
import { modelUsage } from './usage';
import { typedModelRoute } from './typed-model';

type Profile = RuntimeConfig['profile'];
export function conversationTextRoute(options: {
  profile(): Profile;
  callProfile(): Profile;
  callActive(): boolean;
  store: Store;
  session: SessionId;
  registry: LiveRegistry;
  secrets: SecretOptions;
  http: ModelHttp | undefined;
}) {
  const { store, session } = options;
  return (
    reference?: TypedMessageId,
    model: string | null = store.textModels.get(session) ?? null,
    effort: string | null = store.textEfforts.get(session) ?? null,
  ) => {
    const configured = options.profile();
    const call = options.callProfile();
    const profile =
      !configured.dispatcher &&
      options.callActive() &&
      call.live.adapter !== configured.live.adapter
        ? call
        : configured;
    return typedModelRoute(
      profile,
      options.registry.resolveLive(profile),
      options.secrets,
      options.http,
      {
        ...(model === null ? {} : { model }),
        ...(effort === null ? {} : { effort }),
        ...(reference
          ? {
              track: modelUsage(store, {
                source: 'text',
                sessionId: session,
                reference,
                executionRoute: 'direct_model_api',
              }),
            }
          : {}),
      },
    );
  };
}
