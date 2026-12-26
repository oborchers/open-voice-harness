import type { Store } from '@ovh/core';
import type { ModelHttp, RuntimeConfig, SessionId, TypedMessageId } from '@ovh/core/contracts';
import type { LiveRegistry } from './live-registry';
import type { SecretOptions } from '../platform/secrets';
import { modelUsage } from './usage';
import { savedTextChoice } from './saved-text-choice';
import { textModelFits, typedModelRoute } from './typed-model';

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
  const connection = () => {
    const configured = options.profile();
    const call = options.callProfile();
    const profile =
      !configured.dispatcher &&
      options.callActive() &&
      call.live.adapter !== configured.live.adapter
        ? call
        : configured;
    return { profile, live: options.registry.resolveLive(profile) };
  };
  const fits = () => {
    const { profile, live } = connection();
    return textModelFits(profile, live);
  };
  // An omitted model or effort takes the saved choice; null takes the connection's default.
  const route = (reference?: TypedMessageId, model?: string | null, effort?: string | null) => {
    const { profile, live } = connection();
    const saved = savedTextChoice(store, session, textModelFits(profile, live));
    const chosen = model === undefined ? saved.model : model;
    const level = effort === undefined ? saved.effort : effort;
    return typedModelRoute(profile, live, options.secrets, options.http, {
      ...(chosen ? { model: chosen } : {}),
      ...(level ? { effort: level } : {}),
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
    });
  };
  /** During a call, text stays on the previous provider while settings already show the new one. */
  const switched = () => connection().profile.live.adapter !== options.profile().live.adapter;
  return Object.assign(route, { fits, switched });
}
