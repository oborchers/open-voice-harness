import type {
  EffectiveConfig,
  ModelConfig,
  ModelRoleOverrides,
  ModelRoleSettings,
  SelectedLive,
} from '@ovh/core/contracts';
import { fakeSummaryAdapter, textChoiceModels } from '@ovh/live';
import { modelConnectionSettings } from './model-role-connections';
import { titleCredentialReference } from './title-model';
import { textModelConnection } from './typed-model';
import { summaryConnection, summariesEnabled, summaryModelReady } from './summary-connection';
import { textTitleCredentialAvailable, type SummaryAccess } from './summary-access';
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
    summary: CatalogResult;
    text: CatalogResult | undefined;
    access: SummaryAccess;
  },
): ModelRoleSettings {
  const { profile } = effective.values;
  const { access } = catalogs;
  const dispatcher = modelConnectionSettings(
    base,
    effective,
    'dispatcher',
    saved?.dispatcher,
    catalogs.dispatcher,
  );
  const summary = modelConnectionSettings(
    base,
    effective,
    'summary',
    saved?.summary,
    catalogs.summary,
  );
  return {
    ...(dispatcher ? { dispatcher } : {}),
    ...(summary ? { summary } : {}),
    summaries: summaryMode(live, profile, access.available),
    summaryEnablement: summaryEnablement(base.values.profile, profile, saved, access),
    typed: typedConnection(profile, live, catalogs.text),
    callControl: callControl(dispatcher, live),
    titles: {
      selected: profile.conversation_title_model ?? 'off',
      inherited: base.values.profile.conversation_title_model ?? 'off',
      origin: effective.origins['profile.conversation_title_model'] ?? 'defaults',
      overridden: saved?.titles != null,
      available: (['text', 'summary'] as const).filter(
        (choice) =>
          (choice === 'summary'
            ? access.available
            : textTitleCredentialAvailable(profile, access)) &&
          titleCredentialReference({ ...profile, conversation_title_model: choice }),
      ),
    },
  };
}

function summaryEnablement(
  base: EffectiveConfig['values']['profile'],
  profile: EffectiveConfig['values']['profile'],
  saved: ModelRoleOverrides | undefined,
  access: SummaryAccess,
): NonNullable<ModelRoleSettings['summaryEnablement']> {
  const summaryAvailable = access.available;
  return {
    ...(access.credentialChoices ? { credentialChoices: access.credentialChoices } : {}),
    ...(summaryConnection(profile)?.adapter === 'responses'
      ? { credentialSource: summaryConnection(profile)?.credentialSource ?? ('summary' as const) }
      : {}),
    enabled: summariesEnabled(profile),
    inherited: summariesEnabled(base),
    overridden: saved?.summaries != null,
    available: Boolean(summaryConnection(profile)) && summaryAvailable,
    ...(!summaryConnection(profile)
      ? { problem: 'Set up a compatible OpenAI connection to use model summaries.' }
      : access.problem
        ? { problem: access.problem }
        : !summaryAvailable
          ? {
              problem:
                'The summary API key is unavailable. Check the existing connection in API keys.',
            }
          : {}),
  };
}

function summaryMode(
  live: SelectedLive,
  profile: EffectiveConfig['values']['profile'],
  available: boolean,
): ModelRoleSettings['summaries'] {
  if (
    !live.resolved.summary ||
    !summariesEnabled(profile) ||
    !available ||
    !summaryModelReady(profile)
  )
    return 'off';
  if (profile.summary?.adapter === fakeSummaryAdapter) return 'local';
  return profile.summary?.adapter === 'responses' ? 'model' : 'off';
}
