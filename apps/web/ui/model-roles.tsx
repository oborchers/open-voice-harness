import { useState, type ReactNode } from 'react';
import type {
  LiveSettings,
  ModelConnectionOverride,
  ModelConnectionSettings,
  ModelRoleOverrides,
  ModelRoleSettings,
} from '@ovh/core/contracts';
import { Button } from './button';
import type { LivePreferences } from './live-preferences';
import { SettingSelect } from './setting-select';
import { settingSource } from './setting-source';
import { SummarySettings } from './summary-settings';

type Role = 'dispatcher' | 'summary';
type Titles = ModelRoleSettings['titles'];
type TitleChoice = Titles['selected'];
type SaveRoles = (input: ModelRoleOverrides) => void;

const inherit = 'inherit';
const providerDefault = 'provider-default';
const roleNames = { dispatcher: 'Text model', summary: 'Summary model' };
const titleNames = { off: 'Local title', text: 'Text model', summary: 'Summary model' };

function modelSource(origin: string) {
  return origin === 'defaults' ? 'Built-in default' : settingSource(origin);
}

function effortLabel(effort: string) {
  if (effort === 'xhigh') return 'Extra high';
  if (effort === 'max') return 'Maximum';
  return effort[0]!.toUpperCase() + effort.slice(1);
}

function effortDefault(effort: string | undefined) {
  return effort ? `Provider default (${effortLabel(effort)})` : 'Provider default';
}

function useDraft<T>(saved: T, revision: string) {
  const [draft, setDraft] = useState<{ value: T; revision: string }>();
  return [
    draft?.revision === revision ? draft.value : saved,
    (value: T) => setDraft({ value, revision }),
  ] as const;
}

export function ModelRoles({
  settings,
  changes,
  typedDelivery,
}: {
  settings: LiveSettings;
  changes: LivePreferences;
  typedDelivery: ReactNode;
}) {
  const roles = settings.modelRoles;
  if (!roles) return null;
  const disabled = changes.status.busy;
  const save = (modelRoles: ModelRoleOverrides) => changes.save({ modelRoles });
  return (
    <section className="space-y-5 border-t border-line pt-4" aria-label="Model roles">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">Text replies</h4>
        <p className="text-xs text-muted">
          Answers typed messages outside a call and handles attachments. Depending on your
          connection, model requests may incur costs.
        </p>
      </div>
      {roles.dispatcher ? (
        <Connection
          role="dispatcher"
          config={roles.dispatcher}
          uses={dispatcherUses(roles)}
          titles={roles.titles.selected === 'text' && roles.titles.available.includes('text')}
          disabled={disabled}
          save={save}
        />
      ) : (
        <RoleNote title="Text model">
          {roles.typed.model
            ? `Uses ${roles.typed.model} from the voice adapter by default.${roles.typed.sharedReasoning ? ' The default model and effort are shared with Call reasoning above.' : ''} You can choose another text model for a conversation without changing the call.`
            : 'No separate text model is configured.'}
        </RoleNote>
      )}
      {typedDelivery}
      {changes.displayedCall && settings.typedInput?.direct && (
        <p className="text-xs text-muted">
          Plain messages in this call go directly to the voice model.{' '}
          {settings.typedInput.problem
            ? 'Configure a text model to send attachments.'
            : 'Attached files use the text model.'}
        </p>
      )}
      <BackgroundRoles
        roles={roles}
        currentSummary={settings.callSummaryModel}
        disabled={disabled}
        save={save}
      />
    </section>
  );
}

function BackgroundRoles({
  roles,
  currentSummary,
  disabled,
  save,
}: {
  roles: ModelRoleSettings;
  currentSummary: string | undefined;
  disabled: boolean;
  save: SaveRoles;
}) {
  return (
    <>
      <div className="space-y-1 border-t border-line pt-4">
        <h4 className="text-sm font-medium">Summaries and titles</h4>
        <p className="text-xs text-muted">
          Optional background work. Summaries retain context for later calls. Titles name
          conversations.
        </p>
      </div>
      <SummarySettings
        control={roles.summaryEnablement}
        overrides={roles.summary?.overrides ?? {}}
        disabled={disabled}
        save={save}
      />
      {roles.summary ? (
        <Connection
          role="summary"
          config={roles.summary}
          uses={summaryUses(roles)}
          titles={roles.titles.selected === 'summary' && roles.titles.available.includes('summary')}
          currentSummary={currentSummary}
          disabled={disabled}
          save={save}
        />
      ) : (
        <RoleNote title="Summaries">
          {roles.summaries === 'local'
            ? 'Uses a local summarizer.'
            : 'No summary model is configured.'}
        </RoleNote>
      )}
      <TitleSettings roles={roles} save={save} disabled={disabled} />
    </>
  );
}

function RoleNote({ title, children }: { title: string; children: string }) {
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium">{title}</h4>
      <p className="text-xs break-words text-muted">{children}</p>
    </div>
  );
}

function dispatcherUses(roles: ModelRoleSettings) {
  return [
    'Default for typed replies unless you choose another model in a conversation.',
    ...(roles.callControl.source === 'dispatcher'
      ? ['Also handles tool decisions from the next call. This model setting changes both uses.']
      : ['Call reasoning uses separate settings.']),
    ...(roles.titles.selected === 'text' && roles.titles.available.includes('text')
      ? ['future model titles']
      : []),
  ].join(' · ');
}

function summaryUses(roles: ModelRoleSettings) {
  const titles = roles.titles.selected === 'summary' && roles.titles.available.includes('summary');
  if (roles.summaries === 'model')
    return titles
      ? 'Summaries from the next call · future model titles'
      : 'Summaries from the next call';
  return titles
    ? 'Future model titles. Automatic summaries are off.'
    : 'Automatic summaries are off.';
}

function Connection({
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
  const [draft, setDraft] = useDraft(saved, JSON.stringify(config));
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

function TitleSettings({
  roles,
  disabled,
  save,
}: {
  roles: ModelRoleSettings;
  disabled: boolean;
  save: SaveRoles;
}) {
  const { titles, dispatcher, summary } = roles;
  const [draft, setDraft] = useDraft(titles.selected, JSON.stringify(titles));
  const options = (['off', 'text', 'summary'] as const).map((value) => {
    if (value === 'off') return { value, label: 'Local title (no model)' };
    const connection = value === 'text' ? dispatcher : summary;
    return {
      value,
      label: connection
        ? `${titleNames[value]} (${connection.model})`
        : `${titleNames[value]} unavailable`,
      disabled: !titles.available.includes(value),
    };
  });
  const unavailable = titles.selected !== 'off' && !titles.available.includes(titles.selected);
  return (
    <section className="space-y-2">
      <SettingSelect
        label="Conversation titles"
        value={draft}
        options={options}
        disabled={disabled}
        change={(value) => setDraft(value as TitleChoice)}
      />
      <p className="text-xs text-muted">
        Local titles use the first message without a model request. Model titles make an additional
        request that may incur costs.
      </p>
      <p className="text-xs text-muted">
        Default: {titleNames[titles.inherited]}. Source: {modelSource(titles.origin)}. Applies the
        next time a conversation qualifies for a title.
      </p>
      {unavailable && (
        <p className="text-xs text-muted">
          Using local titles. Check the selected connection’s API key, token prices and context
          limit.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={
            disabled ||
            draft === titles.selected ||
            (draft !== 'off' && !titles.available.includes(draft))
          }
          onClick={() => save({ titles: draft })}
        >
          Save title setting
        </Button>
        {titles.overridden && (
          <Button variant="ghost" disabled={disabled} onClick={() => save({ titles: null })}>
            Reset title setting
          </Button>
        )}
      </div>
    </section>
  );
}
