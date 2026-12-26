import type {
  EffectiveConfig,
  ModelConfig,
  ModelRoleOverrides,
  ModelRoleSettings,
  SelectedLive,
} from '@ovh/core/contracts';
import { fakeSummaryAdapter, textChoiceModels } from '@ovh/live';
import { providerBackground, summariesEnabled, titlesEnabled } from './background-roles';
import { textModelConnection } from './typed-model';
import type { CatalogResult } from './live-models';

type Profile = EffectiveConfig['values']['profile'];

/** A connection without an adapter setting that names text models lists them here. */
function listedChoices(config: ModelConfig, catalog: CatalogResult | undefined) {
  if (!catalog || catalog.status === 'unavailable') return;
  const listed = catalog.status === 'ready' ? new Set(catalog.models) : undefined;
  return textChoiceModels(config)
    .filter(({ id }) => !listed || listed.has(id))
    .map(({ id, label, efforts, default: defaultEffort }) => ({
      model: id,
      label,
      efforts: [...efforts],
      ...(defaultEffort ? { defaultEffort } : {}),
    }));
}

function typedConnection(
  live: SelectedLive,
  catalog: CatalogResult | undefined,
): ModelRoleSettings['typed'] {
  const selected = textModelConnection(live);
  if (!selected) return { source: 'none' };
  const choices = listedChoices(selected.config, catalog);
  return {
    source: 'live-adapter',
    model: selected.config.model,
    ...(choices ? { choices } : {}),
    ...(selected.sharesDelegation ? { sharedReasoning: true } : {}),
  };
}

function callControl(live: SelectedLive): ModelRoleSettings['callControl'] {
  const { delegationSelection, connection } = live.resolved;
  if (delegationSelection) return { source: 'live-reasoning', model: delegationSelection.model };
  return { source: 'voice', ...(connection.model ? { model: connection.model } : {}) };
}

export function applyModelRoles(
  profile: Profile,
  overrides: ModelRoleOverrides | undefined,
  origins?: Record<string, string>,
) {
  const { summaries, titles } = overrides ?? {};
  if (summaries != null) {
    profile.summary = { ...profile.summary, enabled: summaries };
    if (origins) origins['profile.summary.enabled'] = 'browser-settings';
  }
  if (titles != null) {
    profile.conversation_titles = titles;
    if (origins) origins['profile.conversation_titles'] = 'browser-settings';
  }
}

export function updateModelRoles(
  saved: ModelRoleOverrides | undefined,
  input: ModelRoleOverrides,
): ModelRoleOverrides {
  const next = { ...saved };
  if (input.titles === null) delete next.titles;
  else if (input.titles !== undefined) next.titles = input.titles;
  if (input.summaries === null) delete next.summaries;
  else if (input.summaries !== undefined) next.summaries = input.summaries;
  return next;
}

export function modelRoles(
  base: EffectiveConfig,
  effective: EffectiveConfig,
  saved: ModelRoleOverrides | undefined,
  live: SelectedLive,
  catalogs: {
    text: CatalogResult | undefined;
    /** Whether the voice provider's API key can be read. */
    backgroundKey: boolean;
  },
): ModelRoleSettings {
  const { profile } = effective.values;
  const local = profile.live.adapter === fakeSummaryAdapter;
  const summaryAvailable = local || catalogs.backgroundKey;
  return {
    summaries:
      !live.resolved.summary || !summariesEnabled(profile) || !summaryAvailable
        ? 'off'
        : local
          ? 'local'
          : 'model',
    summaryEnablement: summaryEnablement(base, profile, saved, summaryAvailable),
    typed: typedConnection(live, catalogs.text),
    callControl: callControl(live),
    titles: titleSettings(base, effective, saved, catalogs.backgroundKey),
  };
}

function titleSettings(
  base: EffectiveConfig,
  effective: EffectiveConfig,
  saved: ModelRoleOverrides | undefined,
  key: boolean,
): ModelRoleSettings['titles'] {
  const { profile } = effective.values;
  const model = providerBackground(profile)?.label;
  return {
    enabled: titlesEnabled(profile),
    inherited: titlesEnabled(base.values.profile),
    origin: effective.origins['profile.conversation_titles'] ?? 'defaults',
    overridden: saved?.titles != null,
    available: Boolean(model) && key,
    ...(model ? { model } : {}),
  };
}

function summaryEnablement(
  base: EffectiveConfig,
  profile: Profile,
  saved: ModelRoleOverrides | undefined,
  available: boolean,
): NonNullable<ModelRoleSettings['summaryEnablement']> {
  const model = providerBackground(profile)?.label;
  return {
    enabled: summariesEnabled(profile),
    inherited: summariesEnabled(base.values.profile),
    overridden: saved?.summaries != null,
    available,
    ...(model ? { model } : {}),
    ...(model && !available
      ? { problem: 'The API key of the voice provider is unavailable. Check it in API keys.' }
      : {}),
  };
}
