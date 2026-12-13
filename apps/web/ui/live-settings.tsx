import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { AdapterSettingValue, AdapterSettingsValues, LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import { ReasoningControls, reasoningSettings, ReasoningStatus } from './reasoning-controls';
import { AdapterSetting } from './adapter-setting';
import { SettingSelect } from './setting-select';
import { SettingsFooter } from './settings-status';
import { LanguageSetting } from './language-setting';

type Part = 'models' | 'voice';
type Field = LiveSettings['adapters'][number]['descriptor']['settings'][number];

const isReasoning = ({ applies }: Field) => applies === 'next-response';

const partOf = (field: Field): Part =>
  field.key === 'model' || field.group === 'limits' || isReasoning(field) ? 'models' : 'voice';

export function LiveOptions({
  part,
  settings,
  changes: { status, save },
}: {
  part: Part;
  settings: LiveSettings;
  changes: LivePreferences;
}) {
  const reasoning = part === 'models' ? reasoningSettings(settings) : undefined;
  const current = settings.adapters.find(({ descriptor }) => descriptor.id === settings.selected)!;
  const saveFields = (values: AdapterSettingsValues, resetLanguage = false) => {
    save({
      ...(resetLanguage ? { language: null } : {}),
      adapters: {
        [settings.selected]: { configVersion: current.descriptor.configVersion, values },
      },
    });
  };
  const change = (key: string, value: AdapterSettingValue) => {
    const overrides = { ...current.overrides, [key]: value };
    if (current.defaults[key] === value || (value === 0 && current.defaults[key] === undefined))
      delete overrides[key];
    saveFields(overrides);
  };
  // Reset touches only what this page shows.
  const here = new Set(
    current.descriptor.settings.filter((field) => partOf(field) === part).map(({ key }) => key),
  );
  const language = part === 'voice' ? settings.language : undefined;
  const reset = () =>
    saveFields(
      Object.fromEntries(Object.entries(current.overrides).filter(([key]) => !here.has(key))),
      language?.overridden,
    );
  return (
    <section aria-labelledby="live-settings-heading" className="space-y-5">
      <h3 id="live-settings-heading" className="sr-only">
        {part === 'models' ? 'Provider and model' : 'Voice and turn detection'}
      </h3>
      {part === 'models' && (
        <ProviderSelect settings={settings} save={save} disabled={status.busy} />
      )}
      <AdapterFields
        key={part}
        part={part}
        settings={current}
        disabled={status.busy}
        change={change}
        language={
          language && (
            <LanguageSetting
              key={language.value}
              settings={language}
              disabled={status.busy}
              save={(language) => save({ language })}
            />
          )
        }
        reasoning={
          reasoning && (
            <section className="space-y-3">
              <h4 className="text-xs font-medium text-muted">Reasoning model</h4>
              <ReasoningControls settings={reasoning} save={save} disabled={status.busy} />
              <ReasoningStatus result={settings.call} settings={reasoning} />
            </section>
          )
        }
      />
      <SettingsFooter
        status={status}
        reset={reset}
        resetLabel={part === 'voice' ? 'Reset voice' : 'Reset to defaults'}
        disabled={
          !language?.overridden && !Object.keys(current.overrides).some((key) => here.has(key))
        }
      />
    </section>
  );
}

function ProviderSelect({
  settings,
  save,
  disabled,
}: {
  settings: LiveSettings;
  save: LivePreferences['save'];
  disabled: boolean;
}) {
  return (
    <SettingSelect
      label="Voice provider"
      value={settings.selected}
      options={settings.adapters.map(({ descriptor, selectable }) => ({
        value: descriptor.id,
        label: selectable ? descriptor.label : `${descriptor.label} (configure in profile)`,
        disabled: !selectable,
      }))}
      change={(adapter) => save({ adapter })}
      disabled={disabled}
    />
  );
}

const groups = [
  { id: 'voice', title: 'Voice' },
  { id: 'limits', title: 'Limits' },
  { id: 'detection', title: 'Turn detection' },
] as const;

function AdapterFields({
  part,
  settings,
  disabled,
  change,
  language,
  reasoning,
}: {
  part: Part;
  settings: LiveSettings['adapters'][number];
  disabled: boolean;
  change: (key: string, value: AdapterSettingValue) => void;
  language: ReactNode;
  reasoning: ReactNode;
}) {
  const visible = settings.descriptor.settings.filter(
    (field) =>
      partOf(field) === part &&
      (!field.visibleWhen || settings.values[field.visibleWhen.key] === field.visibleWhen.value),
  );
  return (
    <>
      {settings.issues.map((issue) => (
        <p key={issue} className="text-sm text-muted">
          {issue}
        </p>
      ))}
      {groups.map(({ id, title }) => {
        const fields = visible.filter(
          (field) => !isReasoning(field) && (field.group ?? 'voice') === id,
        );
        const heading = id === 'voice' && part === 'models' ? 'Model' : title;
        return (
          <Fragment key={id}>
            {(fields.length > 0 || (id === 'voice' && language)) && (
              <section className="space-y-3">
                <h4 className="text-xs font-medium text-muted">{heading}</h4>
                {id === 'voice' && language}
                {fields.map((field) => (
                  <AdapterSetting
                    key={field.key}
                    field={field}
                    value={settings.values[field.key]}
                    disabled={disabled}
                    change={(value) => change(field.key, value)}
                  />
                ))}
              </section>
            )}
            {id === 'voice' && reasoning}
          </Fragment>
        );
      })}
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer py-3 font-medium">Setting sources</summary>
        <dl className="grid grid-cols-2 gap-3 text-xs text-muted">
          {visible.map(({ key, label }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd className="break-words">
                {settings.origins[key] === 'browser-settings'
                  ? 'Saved in Settings'
                  : settings.origins[key]}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}
