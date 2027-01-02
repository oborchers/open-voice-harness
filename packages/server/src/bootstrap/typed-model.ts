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
  fitsTextProvider,
  nativeMediaTypes,
  sdkModelProvider,
  textChoiceModels,
  usesResponses,
} from '@ovh/live';
import { modelHttp } from '../platform/model';
import { liveSecrets } from './secrets';
import type { SecretOptions } from '../platform/secrets';

type Profile = RuntimeConfig['profile'];

export const noTextModel = 'The selected voice adapter offers no text model.';

export function textModelConnection(live?: SelectedLive) {
  if (!live?.resolved.textModel) return;
  return { ...live.resolved.textModel, descriptor: live.descriptor };
}

export function textModelFits(live?: SelectedLive) {
  const config = textModelConnection(live)?.config;
  if (config)
    return (choice: { model?: string; effort?: string }) => fitsTextProvider(config, choice);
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
  const connection = textModelConnection(live);
  if (!connection) return;
  const config = selectedTextConfig(connection.config, options.model, options.effort);
  const { track } = options;
  return {
    ...textFacts(config),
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

/** Efforts come from the capability matrix, so only a known model offers a choice. */
function textFacts(config: ModelConfig) {
  const choices = textChoiceModels(config);
  const known = choices.find(({ id }) => id === config.model);
  const effort = config.reasoning_effort ?? known?.default;
  return {
    model: config.model,
    selectable: choices.length > 0,
    efforts: known ? [...known.efforts] : ([] as string[]),
    nativeMediaTypes: [...nativeMediaTypes(config.adapter, usesResponses(config))],
    ...(effort ? { effort } : {}),
  };
}

function selectedTextConfig(base: ModelConfig, selected?: string, effort?: string): ModelConfig {
  const config = structuredClone(base);
  if (selected && selected !== config.model) {
    const choices = textChoiceModels(config);
    const choice = choices.find(({ id }) => id === selected);
    if (!choices.length || !fitsTextProvider(config, { model: selected }))
      throw new InputError('This text connection does not support that model choice.');
    const configured = config.reasoning_effort;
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
  }
  if (effort !== undefined) {
    const known = textChoiceModels(config).find(({ id }) => id === config.model);
    if (!known?.efforts.some((value) => value === effort))
      throw new InputError(
        `This text connection does not support reasoning effort "${effort}" for ${config.model}.`,
      );
    config.reasoning_effort = effort;
  }
  return config;
}

export function requireTextModel(route: ReturnType<typeof typedModelRoute>): ModelProvider {
  if (!route) throw new InputError(noTextModel);
  return route.create();
}
