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
  summaryDefaults,
  summaryProvider,
  summaryTextConfig,
  validateResponsesEffort,
  supportedResponsesModel,
} from '@ovh/live';
import type { CatalogResult } from './live-models';
import { validateSummaryProfile } from './summary';
import { titleCredentialReference, titleModelEvidence } from './title-model';

type Profile = RuntimeConfig['profile'];
type Connection = 'dispatcher' | 'summary';
type Summary = NonNullable<Profile['summary']>;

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

function adjustSummary(base: Summary, change: ModelConnectionOverride): Summary {
  const config = { ...base };
  const inherited = base.model ?? summaryDefaults.model;
  if (change.model !== undefined && change.model !== inherited) {
    config.model = change.model;
    delete config.contextWindowTokens;
    delete config.inputUsdPerMillion;
    delete config.outputUsdPerMillion;
    delete config.reasoningEffort;
  }
  if (change.reasoningEffort === 'provider-default') delete config.reasoningEffort;
  else if (change.reasoningEffort !== undefined) config.reasoningEffort = change.reasoningEffort;
  return config;
}

function selectableModels(profile: Profile, role: Connection): string[] {
  if (role === 'summary') {
    const config = profile.summary;
    if (config?.adapter !== 'responses') return [];
    return [...new Set([config.model ?? summaryDefaults.model, summaryDefaults.model])];
  }
  const config = profile.dispatcher;
  if (!config) return [];
  return [...new Set([config.model, ...textReasoningModels(config).map(({ id }) => id)])];
}

function connectionConfig(profile: Profile, role: Connection, model: string) {
  if (role === 'dispatcher') return adjustDispatcher(profile.dispatcher!, { model });
  return summaryTextConfig(adjustSummary(profile.summary!, { model }));
}

function reasoningChoice(profile: Profile, role: Connection, model: string) {
  return textReasoningModels(role === 'dispatcher' ? profile.dispatcher : undefined).find(
    ({ id }) => id === model,
  );
}

function validateConnection(profile: Profile, role: Connection, change: ModelConnectionOverride) {
  const models = selectableModels(profile, role);
  const model = change.model ?? models[0];
  const supported =
    role === 'dispatcher' &&
    profile.dispatcher &&
    hasResponsesChoices(profile.dispatcher) &&
    model &&
    supportedResponsesModel(model);
  if (!model || (!models.includes(model) && !supported))
    throw new InputError('Choose a supported model on an existing connection.');
  if (change.reasoningEffort !== undefined) {
    if (!reasoningChoice(profile, role, model))
      throw new InputError('Reasoning effort options are unverified for this model and endpoint.');
    if (change.reasoningEffort !== 'provider-default')
      validateResponsesEffort(model, change.reasoningEffort);
  }
  if (role === 'summary')
    validateSummaryProfile({ ...profile, summary: adjustSummary(profile.summary!, change) });
}

export function applyModelRoles(
  profile: Profile,
  overrides: ModelRoleOverrides | undefined,
  origins?: Record<string, string>,
) {
  const { dispatcher, summary, titles } = overrides ?? {};
  if (dispatcher && profile.dispatcher) {
    profile.dispatcher = adjustDispatcher(profile.dispatcher, dispatcher);
    markConnection(origins, 'dispatcher', dispatcher, 'reasoning_effort');
  }
  if (summary && profile.summary?.adapter === 'responses') {
    profile.summary = adjustSummary(profile.summary, summary);
    markConnection(origins, 'summary', summary, 'reasoningEffort');
  }
  if (titles != null) {
    profile.conversation_title_model = titles;
    if (origins) origins['profile.conversation_title_model'] = 'browser-settings';
  }
}

function markConnection(
  origins: Record<string, string> | undefined,
  role: Connection,
  change: ModelConnectionOverride,
  effortKey: string,
) {
  if (!origins) return;
  if (change.model !== undefined) origins[`profile.${role}.model`] = 'browser-settings';
  if (change.reasoningEffort !== undefined || change.model !== undefined)
    origins[`profile.${role}.${effortKey}`] = 'browser-settings';
}

function normalizeConnection(
  base: Profile,
  role: Connection,
  change: ModelConnectionOverride | null | undefined,
): ModelConnectionOverride | undefined {
  if (!change) return;
  validateConnection(base, role, change);
  const model = change.model === selectableModels(base, role)[0] ? undefined : change.model;
  const { reasoningEffort } = change;
  if (model === undefined && reasoningEffort === undefined) return;
  return {
    ...(model === undefined ? {} : { model }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  };
}

export function loadModelRoles(base: Profile, saved: ModelRoleOverrides | undefined) {
  const overrides: ModelRoleOverrides = {};
  for (const role of ['dispatcher', 'summary'] as const) {
    try {
      const change = normalizeConnection(base, role, saved?.[role]);
      if (change) overrides[role] = change;
    } catch {
      console.warn(
        `Ignoring saved ${role} model settings because the connection no longer supports them.`,
      );
    }
  }
  if (saved?.titles != null) overrides.titles = saved.titles;
  return overrides;
}

export function updateModelRoles(
  base: Profile,
  saved: ModelRoleOverrides | undefined,
  input: ModelRoleOverrides,
): ModelRoleOverrides {
  const next = { ...saved };
  for (const role of ['dispatcher', 'summary'] as const) {
    if (input[role] === undefined) continue;
    const change = normalizeConnection(base, role, input[role]);
    if (change) next[role] = change;
    else delete next[role];
  }
  if (input.titles === null) delete next.titles;
  else if (input.titles !== undefined) next.titles = input.titles;
  validateTitleChange(base, saved, next, input);
  return next;
}

function validateTitleChange(
  base: Profile,
  before: ModelRoleOverrides | undefined,
  next: ModelRoleOverrides,
  input: ModelRoleOverrides,
) {
  const current = { ...base };
  const proposed = { ...base };
  applyModelRoles(current, before);
  applyModelRoles(proposed, next);
  const titles = proposed.conversation_title_model;
  if (!titles || titles === 'off' || titleCredentialReference(proposed)) return;
  if (input.titles === 'text' || input.titles === 'summary' || titleCredentialReference(current))
    throw new InputError(
      'Model titles require a known context window and token prices. Choose local titles before switching to an unpriced model.',
    );
}

export function modelConnectionSettings(
  base: EffectiveConfig,
  effective: EffectiveConfig,
  role: Connection,
  overrides: ModelConnectionOverride | null = null,
  catalog: CatalogResult = { status: 'unchecked' },
): ModelConnectionSettings | undefined {
  const profile = base.values.profile;
  const models = selectableModels(profile, role);
  const inheritedModel = models[0];
  if (inheritedModel === undefined) return;
  const model = overrides?.model ?? inheritedModel;
  const candidates =
    catalog.status === 'ready'
      ? catalog.models.filter((value) => eligibleModel(profile, role, value))
      : models.filter(
          (value) =>
            (role === 'dispatcher' && !hasResponsesChoices(profile.dispatcher!)) ||
            eligibleModel(profile, role, value),
        );
  const recommended = latestModelGeneration(candidates);
  const choices = [...new Set([model, inheritedModel, ...recommended])];
  const parts = connectionEffort(base, effective, role);
  const inheritedEffort = parts.read(profile);
  const reasoningEffort = parts.read(effective.values.profile);
  return {
    catalog: catalog.status,
    provider: modelProviderLabel(
      role === 'dispatcher' ? profile.dispatcher!.adapter : summaryProvider,
    ),
    model,
    modelOrigin: effective.origins[`profile.${role}.model`] ?? 'defaults',
    inheritedModel,
    ...parts.origins,
    ...(inheritedEffort === undefined ? {} : { inheritedEffort }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    overrides: overrides ?? {},
    choices: choices.map((value) => {
      const known = reasoningChoice(profile, role, value);
      return {
        model: value,
        label: known?.label ?? value,
        ...(known ? { efforts: [...known.efforts] } : {}),
        ...(known?.default ? { defaultEffort: known.default } : {}),
        titleEligible: Boolean(titleModelEvidence(connectionConfig(profile, role, value))),
        available: recommended.includes(value),
      };
    }),
  };
}

function eligibleModel(profile: Profile, role: Connection, model: string) {
  if (!supportedResponsesModel(model)) return false;
  if (role === 'dispatcher') return hasResponsesChoices(profile.dispatcher!);
  try {
    validateSummaryProfile({ ...profile, summary: adjustSummary(profile.summary!, { model }) });
    return true;
  } catch {
    return false;
  }
}

function connectionEffort(base: EffectiveConfig, effective: EffectiveConfig, role: Connection) {
  const read = (profile: Profile) =>
    role === 'dispatcher'
      ? configuredTextEffort(profile.dispatcher!)?.value
      : profile.summary?.reasoningEffort;
  const path =
    role === 'dispatcher'
      ? 'profile.dispatcher.reasoning_effort'
      : 'profile.summary.reasoningEffort';
  const origin = (config: EffectiveConfig) => {
    if (config.origins[path]) return config.origins[path];
    if (role === 'dispatcher') {
      const effort = configuredTextEffort(config.values.profile.dispatcher!);
      if (effort) return config.origins[`profile.dispatcher.${effort.key}`] ?? 'defaults';
    }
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
