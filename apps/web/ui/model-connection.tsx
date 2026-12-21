import type { ModelConnectionOverride, ModelConnectionSettings } from '@ovh/core/contracts';
import { Button } from './button';
import { effortLabel } from './effort-label';
import { SettingSelect } from './setting-select';
import { settingSource } from './setting-source';
import {
  type Role,
  type SaveRoles,
  inherit,
  providerDefault,
  roleNames,
  modelSource,
  effortDefault,
} from './model-role-shared';
import { useDraft } from './settings-draft';

export function Connection({
  role,
  config,
  uses,
  titles,
  currentSummary,
  disabled,
  save,
}: {
  role: Role;
  config: ModelConnectionSettings;
  uses: string;
  titles: boolean;
  currentSummary?: string | undefined;
  disabled: boolean;
  save: SaveRoles;
}) {
  const saved = { model: config.model, effort: config.overrides.reasoningEffort ?? inherit };
  const edited = useDraft({ connection: saved });
  // A model that another change removed from the list cannot stay selected.
  const listed = ({ model }: Draft) => config.choices.some((choice) => choice.model === model);
  const draft = listed(edited.value.connection) ? edited.value.connection : saved;
  const setDraft = (connection: Draft) => edited.change({ connection });
  const choice = config.choices.find(({ model }) => model === draft.model)!;
  const label = roleNames[role];
  const blocked = titles && !choice.titleEligible;
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{label}</h4>
        <p className="text-xs text-muted">{uses}</p>
        <p className="text-xs break-words text-muted">
          {config.model} · {config.provider} · {modelSource(config.modelOrigin)}
        </p>
        {currentSummary && currentSummary !== config.model && (
          <p className="text-xs break-words text-muted">
            Current call summaries use {currentSummary}.
          </p>
        )}
      </div>
      <ConnectionCatalog config={config} />
      {config.choices.length > 1 && config.choices.some(({ available }) => available !== false) && (
        <SettingSelect
          label={`${label} selection`}
          value={draft.model}
          valueLabel={
            draft.model === config.inheritedModel
              ? `${choice.label} (configured default)`
              : choice.label
          }
          options={config.choices
            .filter(({ available }) => available !== false)
            .map(({ model, label }) => ({
              value: model,
              label: model === config.inheritedModel ? `${label} (configured default)` : label,
            }))}
          change={(model) => setDraft({ model, effort: inherit })}
          disabled={disabled}
        />
      )}
      {config.catalog === 'ready' &&
        !config.choices.some(({ available }) => available !== false) && (
          <p role="status" className="text-xs text-muted">
            This connection lists no suitable {label.toLowerCase()} choices.
          </p>
        )}
      <ConnectionEffort {...{ config, draft, label, disabled }} change={setDraft} />
      {!choice.titleEligible && (
        <p className="text-xs text-muted">
          {blocked
            ? 'Choose local titles before switching models. This model needs token prices and a context limit.'
            : 'Model titles require both token prices and a context limit for this model.'}
        </p>
      )}
      <ConnectionActions {...{ role, config, saved, draft, disabled, blocked, titles, save }} />
    </section>
  );
}

function ConnectionCatalog({ config }: { config: ModelConnectionSettings }) {
  const catalog = config.catalog;
  if (catalog === 'unavailable')
    return (
      <p role="status" className="text-xs text-muted">
        Could not check models for this connection. The saved model still applies. Use Refresh
        available models to try again.
      </p>
    );
  if (catalog === 'ready' && !config.choices.some((choice) => choice.available !== false))
    return (
      <p className="text-xs text-muted">
        No compatible models were returned. The saved model still applies.
      </p>
    );
  return null;
}

function ConnectionActions({
  role,
  config,
  saved,
  draft,
  disabled,
  blocked,
  titles,
  save,
}: {
  role: Role;
  config: ModelConnectionSettings;
  saved: Draft;
  draft: Draft;
  disabled: boolean;
  blocked: boolean;
  titles: boolean;
  save: SaveRoles;
}) {
  const overridden =
    config.overrides.model !== undefined || config.overrides.reasoningEffort !== undefined;
  const baseline = config.choices.find(({ model }) => model === config.inheritedModel)!;
  if (config.choices.length === 1 && !baseline.efforts && !overridden) return null;
  const dirty = saved.model !== draft.model || saved.effort !== draft.effort;
  const label = roleNames[role].toLowerCase();
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        disabled={disabled || !dirty || blocked}
        onClick={() => saveConnection(role, draft, config, save)}
      >
        Save {label} settings
      </Button>
      {overridden && (
        <Button
          variant="ghost"
          disabled={disabled || (titles && !baseline.titleEligible)}
          onClick={() =>
            save({
              [role]: config.overrides.credentialSource
                ? { credentialSource: config.overrides.credentialSource }
                : null,
            })
          }
        >
          Reset {label} settings
        </Button>
      )}
    </div>
  );
}

type Draft = { model: string; effort: string };

function ConnectionEffort({
  config,
  draft,
  label,
  disabled,
  change,
}: {
  config: ModelConnectionSettings;
  draft: Draft;
  label: string;
  disabled: boolean;
  change: (draft: Draft) => void;
}) {
  const choice = config.choices.find(({ model }) => model === draft.model)!;
  const inherited = draft.model === config.inheritedModel ? config.inheritedEffort : undefined;
  const fallback = effortDefault(choice.defaultEffort);
  const inheritLabel = inherited
    ? `Inherit ${effortLabel(inherited)} (${settingSource(config.inheritedEffortOrigin)})`
    : `Inherit ${fallback.toLowerCase()}`;
  if (!choice.efforts)
    return (
      <p className="text-xs text-muted">
        Reasoning effort: {config.reasoningEffort ? effortLabel(config.reasoningEffort) : fallback}.
        Settings has no verified choices for this model and endpoint.
      </p>
    );
  return (
    <SettingSelect
      label={`${label} reasoning effort`}
      value={draft.effort}
      options={[
        { value: inherit, label: inheritLabel },
        { value: providerDefault, label: fallback },
        ...choice.efforts.map((value) => ({ value, label: effortLabel(value) })),
      ]}
      disabled={disabled}
      change={(effort) => change({ ...draft, effort })}
    />
  );
}

function saveConnection(
  role: Role,
  draft: Draft,
  config: ModelConnectionSettings,
  save: SaveRoles,
) {
  const value: ModelConnectionOverride = {
    ...(config.overrides.credentialSource
      ? { credentialSource: config.overrides.credentialSource }
      : {}),
    ...(draft.model === config.inheritedModel ? {} : { model: draft.model }),
    ...(draft.effort === inherit
      ? {}
      : { reasoningEffort: draft.effort as ModelConnectionOverride['reasoningEffort'] & string }),
  };
  save({ [role]: value });
}
