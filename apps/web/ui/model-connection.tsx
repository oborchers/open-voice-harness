import type { ModelConnectionOverride, ModelConnectionSettings } from '@ovh/core/contracts';
import { Button } from './button';
import { effortLabel } from './effort-label';
import { SettingSelect } from './setting-select';
import { settingSource } from './setting-source';
import {
  type SaveRoles,
  inherit,
  providerDefault,
  modelSource,
  effortDefault,
} from './model-role-shared';
import { useDraft } from './settings-draft';

const label = 'Text model';

export function Connection({
  config,
  uses,
  disabled,
  save,
}: {
  config: ModelConnectionSettings;
  uses: string;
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
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{label}</h4>
        <p className="text-xs text-muted">{uses}</p>
        <p className="text-xs break-words text-muted">
          {config.model} · {config.provider} · {modelSource(config.modelOrigin)}
        </p>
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
      <ConnectionEffort {...{ config, draft, disabled }} change={setDraft} />
      <ConnectionActions {...{ config, saved, draft, disabled, save }} />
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
  config,
  saved,
  draft,
  disabled,
  save,
}: {
  config: ModelConnectionSettings;
  saved: Draft;
  draft: Draft;
  disabled: boolean;
  save: SaveRoles;
}) {
  const overridden =
    config.overrides.model !== undefined || config.overrides.reasoningEffort !== undefined;
  const baseline = config.choices.find(({ model }) => model === config.inheritedModel)!;
  if (config.choices.length === 1 && !baseline.efforts && !overridden) return null;
  const dirty = saved.model !== draft.model || saved.effort !== draft.effort;
  return (
    <div className="flex flex-wrap gap-2">
      <Button disabled={disabled || !dirty} onClick={() => saveConnection(draft, config, save)}>
        Save {label.toLowerCase()} settings
      </Button>
      {overridden && (
        <Button variant="ghost" disabled={disabled} onClick={() => save({ dispatcher: null })}>
          Reset {label.toLowerCase()} settings
        </Button>
      )}
    </div>
  );
}

type Draft = { model: string; effort: string };

function ConnectionEffort({
  config,
  draft,
  disabled,
  change,
}: {
  config: ModelConnectionSettings;
  draft: Draft;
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

function saveConnection(draft: Draft, config: ModelConnectionSettings, save: SaveRoles) {
  const value: ModelConnectionOverride = {
    ...(draft.model === config.inheritedModel ? {} : { model: draft.model }),
    ...(draft.effort === inherit
      ? {}
      : { reasoningEffort: draft.effort as ModelConnectionOverride['reasoningEffort'] & string }),
  };
  save({ dispatcher: value });
}
