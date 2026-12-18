import { InputError } from '@ovh/core/contracts';
import type {
  ModelHttp,
  ModelProvider,
  ModelConfig,
  ModelUsageObserver,
  RuntimeConfig,
  SelectedLive,
} from '@ovh/core/contracts';
import {
  configuredTextEffort,
  hasResponsesChoices,
  replaceTextEffort,
  sdkModelProvider,
  supportedResponsesModel,
  textReasoningModels,
} from '@ovh/live';
import { dispatcherAccess, modelHttp } from '../platform/model';
import { dispatcherSecrets, liveSecrets } from './secrets';
import type { SecretOptions } from '../platform/secrets';

type Profile = RuntimeConfig['profile'];

export const noTextModel =
  'No text model is available. Configure a text model for the selected voice adapter or set a dispatcher (profile.dispatcher).';

export function textModelConnection(profile: Profile, live?: SelectedLive) {
  if (profile.dispatcher) return { config: profile.dispatcher, source: 'dispatcher' as const };
  if (!live?.resolved.textModel) return;
  return {
    ...live.resolved.textModel,
    descriptor: live.descriptor,
    source: 'live-adapter' as const,
  };
}

export function typedModelRoute(
  profile: Profile,
  live: SelectedLive | undefined,
  secrets: SecretOptions,
  http?: ModelHttp,
  options: {
    track?: (config: ModelConfig) => ModelUsageObserver;
    model?: string;
    effort?: string;
  } = {},
) {
  const connection = textModelConnection(profile, live);
  if (!connection) return;
  const { source } = connection;
  const config = selectedTextConfig(connection.config, options.model, options.effort);
  const { track } = options;
  if (connection.source === 'dispatcher')
    return {
      ...textFacts(config),
      source,
      create: () =>
        sdkModelProvider({
          config,
          ...(track ? { usage: track(config) } : {}),
          ...dispatcherAccess(config, dispatcherSecrets(profile, secrets).resolve),
          ...(http ? { http } : {}),
        }),
    };
  return {
    ...textFacts(config),
    source,
    create: () =>
      sdkModelProvider({
        config,
        ...(track ? { usage: track(config) } : {}),
        http: http ?? modelHttp,
        key: async () => {
          try {
            return await liveSecrets(profile, connection.descriptor, secrets).resolve(
              connection.credentialSlot,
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

/** Efforts come from the capability matrix, so only a known Responses model offers a choice. */
function textFacts(config: ModelConfig) {
  const known = hasResponsesChoices(config)
    ? textReasoningModels(config).find(({ id }) => id === config.model)
    : undefined;
  const configured = configuredTextEffort(config)?.value;
  const effort = configured ?? known?.default;
  return {
    model: config.model,
    selectable: hasResponsesChoices(config),
    efforts: known ? [...known.efforts] : ([] as string[]),
    ...(effort ? { effort } : {}),
  };
}

function selectedTextConfig(base: ModelConfig, selected?: string, effort?: string): ModelConfig {
  const config = structuredClone(base);
  if (selected && selected !== config.model) {
    const choice = textReasoningModels(config).find(({ id }) => id === selected);
    if (!hasResponsesChoices(config) || !supportedResponsesModel(selected))
      throw new InputError('This text connection does not support that model choice.');
    const configured = configuredTextEffort(config)?.value;
    if (
      configured &&
      effort === undefined &&
      choice &&
      !choice.efforts.some((value) => value === configured)
    )
      throw new InputError(
        'This model does not support the configured reasoning effort. Choose another model or change the text settings.',
      );
    config.model = selected;
    // These values describe the configured model, not an arbitrary replacement.
    delete config.context_window_tokens;
    delete config.input_cost_per_token;
    delete config.output_cost_per_token;
  }
  if (effort !== undefined) {
    const known = hasResponsesChoices(config)
      ? textReasoningModels(config).find(({ id }) => id === config.model)
      : undefined;
    if (!known?.efforts.some((value) => value === effort))
      throw new InputError(
        `This text connection does not support reasoning effort "${effort}" for ${config.model}.`,
      );
    replaceTextEffort(config, effort);
  }
  return config;
}

export function requireTextModel(route: ReturnType<typeof typedModelRoute>): ModelProvider {
  if (!route) throw new InputError(noTextModel);
  return route.create();
}
