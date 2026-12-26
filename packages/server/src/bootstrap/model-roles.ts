import type {
  EffectiveConfig,
  ModelConfig,
  ModelRoleOverrides,
  ModelRoleSettings,
  SelectedLive,
} from '@ovh/core/contracts';
import { fakeSummaryAdapter, textChoiceModels } from '@ovh/live';
import { providerBackground, summariesEnabled, titlesEnabled } from './background-roles';
import { modelConnectionSettings } from './model-role-connections';
import { textModelConnection } from './typed-model';
import type { CatalogResult } from './live-models';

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
  profile: EffectiveConfig['values']['profile'],
  live: SelectedLive,
  catalog: CatalogResult | undefined,
): ModelRoleSettings['typed'] {
  const selected = textModelConnection(profile, live);
  if (!selected) return { source: 'none' };
  const choices =
    selected.source === 'live-adapter' ? listedChoices(selected.config, catalog) : undefined;
  return {
    source: selected.source,
    model: selected.config.model,
    ...(choices ? { choices } : {}),
    ...(selected.source === 'live-adapter' && selected.sharesDelegation
      ? { sharedReasoning: true }
      : {}),
  };
}

function callControl(
  dispatcher: ModelRoleSettings['dispatcher'],
  live: SelectedLive,
): ModelRoleSettings['callControl'] {
  const { needsDispatcher, delegationSelection, connection } = live.resolved;
  if (needsDispatcher && dispatcher) return { source: 'dispatcher', model: dispatcher.model };
  if (delegationSelection) return { source: 'live-reasoning', model: delegationSelection.model };
  return { source: 'voice', ...(connection.model ? { model: connection.model } : {}) };
}

export function modelRoles(
  base: EffectiveConfig,
  effective: EffectiveConfig,
  saved: ModelRoleOverrides | undefined,
  live: SelectedLive,
  catalogs: {
    dispatcher: CatalogResult;
    text: CatalogResult | undefined;
    /** Whether the voice provider's API key can be read. */
    backgroundKey: boolean;
  },
): ModelRoleSettings {
  const { profile } = effective.values;
  const local = profile.live.adapter === fakeSummaryAdapter;
  const summaryAvailable = local || catalogs.backgroundKey;
  const dispatcher = modelConnectionSettings(
    base,
    effective,
    saved?.dispatcher,
    catalogs.dispatcher,
  );
  return {
    ...(dispatcher ? { dispatcher } : {}),
    summaries:
      !live.resolved.summary || !summariesEnabled(profile) || !summaryAvailable
        ? 'off'
        : local
          ? 'local'
          : 'model',
    summaryEnablement: summaryEnablement(base, profile, saved, summaryAvailable),
    typed: typedConnection(profile, live, catalogs.text),
    callControl: callControl(dispatcher, live),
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
  profile: EffectiveConfig['values']['profile'],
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
