import { useState } from 'react';
import type {
  AdapterSettingsValues,
  LiveAdapterSettings,
  LiveSelectionStatus,
  LiveSettingField,
  LiveSettings,
  LiveSettingsInput,
} from '@ovh/core/contracts';
import { Button } from './button';
import { SettingSelect } from './setting-select';
import { settingSource } from './setting-source';
import { PanelField } from './panel-field';
import { effortLabel } from './effort-label';

const inherit = 'inherit-profile';
const custom = 'custom-model';
const providerDefault = 'provider-default';

export function reasoningSettings(settings: LiveSettings | undefined) {
  const adapter = settings?.adapters.find(({ descriptor }) => descriptor.id === settings.selected);
  const effort = adapter?.descriptor.settings.find(
    (field) => field.applies === 'next-response' && field.optionsBy,
  );
  const model = adapter?.descriptor.settings.find((field) => field.key === effort?.optionsBy?.key);
  return adapter && model && effort
    ? { adapter, model, effort, sharesTyped: settings?.modelRoles?.typed.sharedReasoning === true }
    : undefined;
}

export type ReasoningSettings = {
  adapter: LiveAdapterSettings;
  model: LiveSettingField;
  effort: LiveSettingField;
  sharesTyped?: boolean;
};
type Save = (input: LiveSettingsInput) => void;

export const modelLabel = ({ model }: ReasoningSettings, value: string) =>
  model.options?.find((option) => option.value === value)?.label ?? value;

export function reasoningLabel(settings: ReasoningSettings) {
  const { adapter, effort, model: modelField } = settings;
  const model = String(adapter.values[modelField.key] ?? '');
  const value = adapter.values[effort.key];
  const fallback = knownDefault(effort, model);
  const effective = value === providerDefault || value === undefined ? fallback : value;
  const label = effort.options?.find((option) => option.value === effective)?.label;
  return `${modelLabel(settings, model)} · ${label ?? 'Provider default'}`;
}

function knownDefault(field: LiveSettingField, model: string) {
  const defaults = field.optionsBy?.defaults ?? {};
  return Object.hasOwn(defaults, model) ? defaults[model]! : providerDefault;
}

function allowed(field: LiveSettingField, model: string, value: string) {
  const options = field.optionsBy?.options ?? {};
  return (
    value === providerDefault || !Object.hasOwn(options, model) || options[model]!.includes(value)
  );
}

function saveReasoning(
  settings: ReasoningSettings,
  { model, effort }: { model?: string; effort?: string },
  save: Save,
) {
  const { adapter } = settings;
  const modelKey = settings.model.key;
  const effortKey = settings.effort.key;
  const overrides: AdapterSettingsValues = { ...adapter.overrides };
  if (model !== undefined) overrides[modelKey] = model;
  if (effort === inherit) delete overrides[effortKey];
  else if (effort !== undefined) overrides[effortKey] = effort;

  const modelValue = String(overrides[modelKey] ?? adapter.defaults[modelKey] ?? '');
  const effortValue = String(
    overrides[effortKey] ?? adapter.defaults[effortKey] ?? providerDefault,
  );
  if (!allowed(settings.effort, modelValue, effortValue)) {
    if (effort !== undefined) return;
    overrides[effortKey] = knownDefault(settings.effort, modelValue);
  }
  save({
    adapters: {
      [adapter.descriptor.id]: {
        configVersion: adapter.descriptor.configVersion,
        values: overrides,
      },
    },
  });
}

export function CustomModel({
  initial,
  disabled,
  save,
}: {
  initial: string;
  disabled: boolean;
  save: (model: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (value.trim()) save(value.trim());
      }}
    >
      <label className="min-w-0 flex-1 space-y-2 text-sm font-medium">
        <span>Custom model ID</span>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={disabled}
          required
          className="h-11 w-full rounded-xl border border-line bg-raise px-3 text-ink focus-visible:outline-2 focus-visible:outline-accent"
        />
      </label>
      <Button type="submit" disabled={disabled || !value.trim()}>
        Use model
      </Button>
    </form>
  );
}

function inheritEffortLabel({ adapter, effort }: ReasoningSettings, model: string) {
  const profileEffort = adapter.defaults[effort.key];
  const origin = adapter.defaultOrigins?.[effort.key] ?? 'defaults';
  const fallback = knownDefault(effort, model);
  const label = (value: typeof profileEffort) =>
    effort.options?.find((option) => option.value === value)?.label ?? String(value);
  if (profileEffort !== undefined && profileEffort !== providerDefault)
    return `Inherit ${label(profileEffort)} (${settingSource(origin)})`;
  const detail = [
    ...(fallback !== providerDefault ? [label(fallback)] : []),
    ...(origin !== 'defaults' ? [settingSource(origin)] : []),
  ].join(', ');
  return detail ? `Inherit provider default (${detail})` : 'Inherit provider default';
}

function reasoningEffortOptions(settings: ReasoningSettings, model: string) {
  const { adapter, effort } = settings;
  const profileEffort = adapter.defaults[effort.key];
  const inheritDisabled =
    typeof profileEffort === 'string' && !allowed(effort, model, profileEffort);
  const unsupported = `Not supported by ${modelLabel(settings, model)}`;
  const inheritLabel = inheritEffortLabel(settings, model);
  return [
    {
      value: inherit,
      label: inheritDisabled ? `${inheritLabel} (${unsupported})` : inheritLabel,
      disabled: inheritDisabled,
    },
    ...(effort.options ?? []).map(({ value, label }) => {
      const disabled = !allowed(effort, model, value);
      return { value, label: disabled ? `${label} (${unsupported})` : label, disabled };
    }),
  ];
}

export function ReasoningControls({
  settings,
  save,
  disabled,
  compact = false,
}: {
  settings: ReasoningSettings;
  save: Save;
  disabled: boolean;
  /** Inside the model panel: fixed field names, and no explanation that is always shown. */
  compact?: boolean;
}) {
  const { adapter, model, effort } = settings;
  const [editing, setEditing] = useState(false);
  const modelValue = String(adapter.values[model.key] ?? '');
  const listed = model.options ?? [];
  const isCustom = !listed.some(({ value }) => value === modelValue);
  const modelOptions = listed.map(({ value, label }) => ({ value: `model:${value}`, label }));
  const choices = [...modelOptions, { value: custom, label: 'Enter a custom model ID…' }];
  const effortOptions = reasoningEffortOptions(settings, modelValue);
  if (compact) return <CompactReasoning settings={settings} save={save} disabled={disabled} />;
  return (
    <div className="space-y-3">
      {settings.sharesTyped && !compact && (
        <p className="text-xs text-muted">
          This model and reasoning effort are shared by call reasoning and typed replies sent to the
          text model.
        </p>
      )}
      <SettingSelect
        label={compact ? 'Model' : model.label}
        value={editing ? custom : `model:${modelValue}`}
        options={choices}
        disabled={disabled}
        change={(value) => {
          setEditing(value === custom);
          if (value !== custom)
            saveReasoning(settings, { model: value.slice('model:'.length) }, save);
        }}
      />
      {editing && (
        <CustomModel
          initial={isCustom ? modelValue : ''}
          disabled={disabled}
          save={(value) => {
            setEditing(false);
            saveReasoning(settings, { model: value }, save);
          }}
        />
      )}
      <SettingSelect
        label={compact ? 'Thinking' : effort.label}
        value={String(adapter.overrides[effort.key] ?? inherit)}
        options={effortOptions}
        disabled={disabled}
        change={(value) => saveReasoning(settings, { effort: value }, save)}
      />
    </div>
  );
}

/** The call model and thinking level inside the panel: values only, no source of a value. */
function CompactReasoning({
  settings,
  save,
  disabled,
}: {
  settings: ReasoningSettings;
  save: Save;
  disabled: boolean;
}) {
  const { adapter, model, effort } = settings;
  const [editing, setEditing] = useState(false);
  const modelValue = String(adapter.values[model.key] ?? '');
  const listed = model.options ?? [];
  const isCustom = !listed.some(({ value }) => value === modelValue);
  const choices = [
    ...listed.map(({ value, label }) => ({ value: `model:${value}`, label })),
    { value: custom, label: 'Enter a custom model ID…' },
  ];
  const profileEffort = adapter.defaults[effort.key];
  const shownDefault = String(
    profileEffort === undefined || profileEffort === providerDefault
      ? knownDefault(effort, modelValue)
      : profileEffort,
  );
  const effective = String(adapter.overrides[effort.key] ?? shownDefault);
  const listedEfforts = effort.options ?? [];
  const labelOf = (value: string) =>
    value === providerDefault ? 'Provider default' : effortLabel(value);
  const efforts = [
    ...[effective, shownDefault]
      .filter((value, at, all) => all.indexOf(value) === at)
      .filter((value) => !listedEfforts.some((option) => option.value === value))
      .map((value) => ({ value, label: labelOf(value) })),
    ...listedEfforts.map(({ value, label }) => ({ value, label })),
  ].map((option) => ({ ...option, disabled: !allowed(effort, modelValue, option.value) }));
  return (
    <div className="space-y-3">
      <PanelField title="Model">
        <SettingSelect
          hideLabel
          label="Model"
          value={editing ? custom : `model:${modelValue}`}
          options={choices}
          disabled={disabled}
          change={(value) => {
            setEditing(value === custom);
            if (value !== custom)
              saveReasoning(settings, { model: value.slice('model:'.length) }, save);
          }}
        />
      </PanelField>
      {editing && (
        <CustomModel
          initial={isCustom ? modelValue : ''}
          disabled={disabled}
          save={(value) => {
            setEditing(false);
            saveReasoning(settings, { model: value }, save);
          }}
        />
      )}
      <PanelField title="Thinking">
        <SettingSelect
          hideLabel
          label="Thinking"
          value={effective}
          options={efforts}
          disabled={disabled}
          change={(value) =>
            saveReasoning(
              settings,
              // The shown default is not stored as a choice of its own.
              { effort: value === shownDefault ? inherit : value },
              save,
            )
          }
        />
      </PanelField>
    </div>
  );
}

export function reasoningTiming(settings: LiveSettings | undefined) {
  const nextAnswer = settings?.callReasoningApplies === 'next-response';
  const deferred = settings?.call?.status === 'next-call';
  return { nextAnswer, deferred, applies: nextAnswer && !deferred ? 'next-response' : 'next-call' };
}

const deferredNotice = 'The saved setting applies from the next call.';

export function ReasoningTiming({
  nextAnswer,
  deferred,
}: {
  nextAnswer: boolean;
  deferred: boolean;
}) {
  const timing = nextAnswer
    ? 'Supported changes apply to the next answer after the provider confirms.'
    : 'Changes apply when you start the next call.';
  return (
    <div className="space-y-1 text-xs text-muted">
      <p aria-live="polite">{deferred ? deferredNotice : timing}</p>
      {nextAnswer && (
        <p>
          {deferred
            ? 'Choose another model or effort to try during this call.'
            : 'A running answer may finish with the previous model.'}
        </p>
      )}
    </div>
  );
}

export function ReasoningStatus({
  result,
  settings,
}: {
  result: LiveSelectionStatus | undefined;
  settings: ReasoningSettings;
}) {
  if (!result || result.status === 'applied') return null;
  let message = 'Switching…';
  if (result.status === 'next-call') message = deferredNotice;
  if (result.status === 'rejected') {
    const rejection = result.message
      ? `OpenAI rejected the change: ${result.message}`
      : 'OpenAI rejected the change.';
    const current = result.previousModel
      ? `This call keeps ${modelLabel(settings, result.previousModel)}.`
      : 'The current reasoning model is unconfirmed.';
    message = `${rejection} ${current} Choose another model or effort to try again.`;
  }
  return (
    <p
      role={result.status === 'rejected' ? 'alert' : 'status'}
      className={result.status === 'rejected' ? 'text-xs text-bad' : 'text-xs text-muted'}
    >
      {message}
    </p>
  );
}
