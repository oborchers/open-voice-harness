import { InputError } from '@ovh/core/contracts';
import type {
  EffectiveConfig,
  ModelConfig,
  ModelConnectionOverride,
  ModelConnectionSettings,
  ModelRoleOverrides,
  RuntimeConfig,
} from '@ovh/core/contracts';
import {
  configuredTextEffort,
  hasResponsesChoices,
  latestModelGeneration,
  modelProviderLabel,
  replaceTextEffort,
  textReasoningModels,
  validateResponsesEffort,
  supportedResponsesModel,
} from '@ovh/live';
import type { CatalogResult } from './live-models';

type Profile = RuntimeConfig['profile'];

function adjustDispatcher(base: ModelConfig, change: ModelConnectionOverride): ModelConfig {
  const config = structuredClone(base);
  const model = change.model ?? base.model;
  if (model !== base.model) {
    config.model = model;
    delete config.context_window_tokens;
    delete config.input_cost_per_token;
    delete config.output_cost_per_token;
  }
  if (model !== base.model || change.reasoningEffort !== undefined)
    replaceTextEffort(
      config,
      change.reasoningEffort === 'provider-default' ? undefined : change.reasoningEffort,
    );
  return config;
}

function selectableModels(profile: Profile): string[] {
  const config = profile.dispatcher;
  if (!config) return [];
  return [...new Set([config.model, ...textReasoningModels(config).map(({ id }) => id)])];
}

function reasoningChoice(profile: Profile, model: string) {
  return textReasoningModels(profile.dispatcher).find(({ id }) => id === model);
}

function validateConnection(profile: Profile, change: ModelConnectionOverride) {
  const models = selectableModels(profile);
  const model = change.model ?? models[0];
  const supported =
    profile.dispatcher &&
    hasResponsesChoices(profile.dispatcher) &&
    model &&
    supportedResponsesModel(model);
  if (!model || (!models.includes(model) && !supported))
    throw new InputError('Choose a supported model on an existing connection.');
  if (change.reasoningEffort !== undefined) {
    if (!reasoningChoice(profile, model))
      throw new InputError('Reasoning effort options are unverified for this model and endpoint.');
    if (change.reasoningEffort !== 'provider-default')
      validateResponsesEffort(model, change.reasoningEffort);
  }
}

export function applyModelRoles(
  profile: Profile,
  overrides: ModelRoleOverrides | undefined,
  origins?: Record<string, string>,
) {
  const { dispatcher, summaries, titles } = overrides ?? {};
  if (dispatcher && profile.dispatcher) {
    profile.dispatcher = adjustDispatcher(profile.dispatcher, dispatcher);
    markConnection(origins, dispatcher);
  }
  if (summaries != null) {
    profile.summary = { ...profile.summary, enabled: summaries };
    if (origins) origins['profile.summary.enabled'] = 'browser-settings';
  }
  if (titles != null) {
    profile.conversation_titles = titles;
    if (origins) origins['profile.conversation_titles'] = 'browser-settings';
  }
}

function markConnection(
  origins: Record<string, string> | undefined,
  change: ModelConnectionOverride,
) {
  if (!origins) return;
  if (change.model !== undefined) origins['profile.dispatcher.model'] = 'browser-settings';
  if (change.reasoningEffort !== undefined || change.model !== undefined)
    origins['profile.dispatcher.reasoning_effort'] = 'browser-settings';
}

function normalizeConnection(
  base: Profile,
  change: ModelConnectionOverride | null | undefined,
): ModelConnectionOverride | undefined {
  if (!change) return;
  validateConnection(base, change);
  const model = change.model === selectableModels(base)[0] ? undefined : change.model;
  const { reasoningEffort } = change;
  if (model === undefined && reasoningEffort === undefined) return;
  return {
    ...(model === undefined ? {} : { model }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  };
}

export function loadModelRoles(base: Profile, saved: ModelRoleOverrides | undefined) {
  const overrides: ModelRoleOverrides = {};
  try {
    const change = normalizeConnection(base, saved?.dispatcher);
    if (change) overrides.dispatcher = change;
  } catch {
    console.warn(
      'Ignoring saved dispatcher model settings because the connection no longer supports them.',
    );
  }
  if (saved?.titles != null) overrides.titles = saved.titles;
  if (saved?.summaries != null) overrides.summaries = saved.summaries;
  return overrides;
}

export function updateModelRoles(
  base: Profile,
  saved: ModelRoleOverrides | undefined,
  input: ModelRoleOverrides,
): ModelRoleOverrides {
  const next = { ...saved };
  if (input.dispatcher !== undefined) {
    const change = normalizeConnection(base, input.dispatcher);
    if (change) next.dispatcher = change;
    else delete next.dispatcher;
  }
  if (input.titles === null) delete next.titles;
  else if (input.titles !== undefined) next.titles = input.titles;
  if (input.summaries === null) delete next.summaries;
  else if (input.summaries !== undefined) next.summaries = input.summaries;
  return next;
}

export function modelConnectionSettings(
  base: EffectiveConfig,
  effective: EffectiveConfig,
  overrides: ModelConnectionOverride | null = null,
  catalog: CatalogResult = { status: 'unchecked' },
): ModelConnectionSettings | undefined {
  const { profile } = base.values;
  const models = selectableModels(profile);
  const inheritedModel = models[0];
  if (inheritedModel === undefined) return;
  const model = overrides?.model ?? inheritedModel;

  const verified = hasResponsesChoices(profile.dispatcher!);
  const candidates =
    catalog.status === 'ready'
      ? catalog.models.filter((value) => verified && supportedResponsesModel(value))
      : models.filter((value) => !verified || supportedResponsesModel(value));
  const recommended = latestModelGeneration(candidates);
  const choices = [...new Set([model, inheritedModel, ...recommended])];

  const parts = connectionEffort(base, effective);
  const inheritedEffort = parts.read(profile);
  const reasoningEffort = parts.read(effective.values.profile);
  return {
    catalog: catalog.status,
    provider: modelProviderLabel(profile.dispatcher!.adapter),
    model,
    modelOrigin: effective.origins['profile.dispatcher.model'] ?? 'defaults',
    inheritedModel,
    ...parts.origins,
    ...(inheritedEffort === undefined ? {} : { inheritedEffort }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    overrides: overrides ?? {},
    choices: choices.map((value) => {
      const known = reasoningChoice(profile, value);
      return {
        model: value,
        label: known?.label ?? value,
        ...(known ? { efforts: [...known.efforts] } : {}),
        ...(known?.default ? { defaultEffort: known.default } : {}),
        available: recommended.includes(value),
      };
    }),
  };
}

function connectionEffort(base: EffectiveConfig, effective: EffectiveConfig) {
  const read = (profile: Profile) => configuredTextEffort(profile.dispatcher!)?.value;
  const origin = (config: EffectiveConfig) => {
    const path = 'profile.dispatcher.reasoning_effort';
    if (config.origins[path]) return config.origins[path];
    const effort = configuredTextEffort(config.values.profile.dispatcher!);
    if (effort) return config.origins[`profile.dispatcher.${effort.key}`] ?? 'defaults';
    return 'defaults';
  };
  return {
    read,
    origins: {
      effortOrigin: origin(effective),
      inheritedEffortOrigin: origin(base),
    },
  };
}
