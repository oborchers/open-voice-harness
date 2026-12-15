import { InputError } from '@ovh/core/contracts';
import type {
  ModelHttp,
  ModelProvider,
  ModelConfig,
  ModelUsageObserver,
  RuntimeConfig,
  SelectedLive,
} from '@ovh/core/contracts';
import { sdkModelProvider } from '@ovh/live';
import { dispatcherAccess, modelHttp } from '../platform/model';
import { dispatcherSecrets, liveSecrets } from './secrets';
import type { SecretOptions } from '../platform/secrets';

type Profile = RuntimeConfig['profile'];

export const noTextModel =
  'No text model is available. Configure a text model for the selected voice adapter or set a dispatcher (profile.dispatcher).';

export function typedModelRoute(
  profile: Profile,
  live: SelectedLive | undefined,
  secrets: SecretOptions,
  http?: ModelHttp,
  track?: (config: ModelConfig) => ModelUsageObserver,
) {
  const config = profile.dispatcher;
  if (config)
    return {
      model: config.model,
      source: 'dispatcher' as const,
      create: () =>
        sdkModelProvider({
          config,
          ...(track ? { usage: track(config) } : {}),
          ...dispatcherAccess(config, dispatcherSecrets(profile, secrets).resolve),
          ...(http ? { http } : {}),
        }),
    };
  const fallback = live?.resolved.textModel;
  if (live && fallback)
    return {
      model: fallback.config.model,
      source: 'live-adapter' as const,
      create: () =>
        sdkModelProvider({
          config: fallback.config,
          ...(track ? { usage: track(fallback.config) } : {}),
          http: http ?? modelHttp,
          key: async () => {
            try {
              return await liveSecrets(profile, live.descriptor, secrets).resolve(
                fallback.credentialSlot,
              )();
            } catch {
              throw new InputError(
                'The voice adapter credential is unavailable. Check its credential settings.',
              );
            }
          },
        }),
    };
}

export function requireTextModel(route: ReturnType<typeof typedModelRoute>): ModelProvider {
  if (!route) throw new InputError(noTextModel);
  return route.create();
}
