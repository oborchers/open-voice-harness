import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { AdapterSettingValue, AdapterSettingsValues, LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';
import {
  ReasoningControls,
  reasoningSettings,
  ReasoningStatus,
  ReasoningTiming,
  reasoningTiming,
} from './reasoning-controls';
import { AdapterSetting } from './adapter-setting';
import { SettingsFooter } from './settings-status';
import { LanguageSetting, ScopedLanguageSetting } from './language-setting';
import { VoiceModel, VoiceProvider } from './voice-selection';
import { ModelRoles } from './model-roles';

type Part = 'models' | 'voice';
type Field = LiveSettings['adapters'][number]['descriptor']['settings'][number];

const isReasoning = ({ applies }: Field) => applies === 'next-response';

const partOf = (field: Field): Part =>
  field.key === 'model' ||
  field.key === 'transport' ||
  field.key === 'typedInput' ||
  field.group === 'limits' ||
  isReasoning(field)
    ? 'models'
    : 'voice';

type LiveOptionsProps = {
  part: Part;
  settings: LiveSettings;
  changes: LivePreferences;
  folder: string | undefined;
  navigate: (path: string) => void;
};

export function LiveOptions({ part, settings, changes, folder, navigate }: LiveOptionsProps) {
  const { status, save } = changes;
  const current = settings.adapters.find(({ descriptor }) => descriptor.id === settings.selected)!;
  const saveFields = (values: AdapterSettingsValues, resetLanguage = false) => {
    save({
      ...(resetLanguage ? { language: null } : {}),
      adapters: {
        [settings.selected]: { configVersion: current.descriptor.configVersion, values },
      },
    });
  };
  const change = (key: string, value: AdapterSettingValue | undefined) => {
    if (value === undefined && !Object.hasOwn(current.overrides, key)) return;
    const overrides = { ...current.overrides };
    if (
      value === undefined ||
      current.defaults[key] === value ||
      (value === 0 && current.defaults[key] === undefined)
    )
      delete overrides[key];
    else overrides[key] = value;
    saveFields(overrides);
  };
  // Reset touches only what this page shows.
  const here = new Set(
    current.descriptor.settings.filter((field) => partOf(field) === part).map(({ key }) => key),
  );
  const language = part === 'voice' ? settings.language : undefined;
  const resetLanguage = language?.overridden && !language.preferences;
  const reset = () =>
    saveFields(
      Object.fromEntries(Object.entries(current.overrides).filter(([key]) => !here.has(key))),
      resetLanguage,
    );
  return (
    <section aria-labelledby="live-settings-heading" className="space-y-5">
      <LiveHeading part={part} status={status} />
      {part === 'models' && <LiveConversation {...{ settings, current, changes, navigate }} />}
      <AdapterFields
        key={`${part}:${settings.selected}`}
        part={part}
        settings={current}
        disabled={status.busy}
        change={change}
        language={
          language && (
            <LanguageOptions
              settings={language}
              disabled={status.busy}
              save={save}
              folder={folder}
            />
          )
        }
        reasoning={part === 'models' && renderReasoning(settings, save, status.busy)}
        models={
          part === 'models' && (
            <ModelRoles
              settings={settings}
              changes={changes}
              typedDelivery={
                <TypedDelivery settings={current} disabled={status.busy} change={change} />
              }
            />
          )
        }
      />
      <SettingsFooter
        status={status}
        showStatus={part !== 'models'}
        reset={reset}
        resetLabel={resetLabel(part, language?.preferences !== undefined)}
        disabled={!resetLanguage && !Object.keys(current.overrides).some((key) => here.has(key))}
      />
    </section>
  );
}

function LiveHeading({ part, status }: { part: Part; status: LivePreferences['status'] }) {
  return (
    <>
      <h3 id="live-settings-heading" className="sr-only">
        {part === 'models' ? 'Provider and model' : 'Voice and turn detection'}
      </h3>
      <p className="text-xs text-muted">
        {part === 'voice'
          ? 'Changes apply to the next call in this working folder.'
          : 'Model choices are saved for this working folder.'}
      </p>
      {part === 'models' && status.notice && (
        <ModelSaveStatus notice={status.notice} failed={status.failed} />
      )}
    </>
  );
}

function LiveConversation({
  settings,
  current,
  changes,
  navigate,
}: {
  settings: LiveSettings;
  current: LiveSettings['adapters'][number];
  changes: LivePreferences;
  navigate: (path: string) => void;
}) {
  return (
    <section className="space-y-3" aria-label="Live conversation">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">Live conversation</h4>
        <p className="text-xs text-muted">
          Listens and speaks during your call. Choose the provider and voice model below.
        </p>
      </div>
      <VoiceProvider {...{ settings, current, changes, navigate }} />
      {settings.modelRoles?.callControl.source === 'voice' && (
        <p className="text-xs text-muted">
          The voice model also handles tool decisions during calls.
        </p>
      )}
    </section>
  );
}

function TypedDelivery({
  settings,
  disabled,
  change,
}: {
  settings: LiveSettings['adapters'][number];
  disabled: boolean;
  change: (key: string, value: AdapterSettingValue | undefined) => void;
}) {
  const field = settings.descriptor.settings.find(({ key }) => key === 'typedInput');
  if (
    !field ||
    (field.visibleWhen && settings.values[field.visibleWhen.key] !== field.visibleWhen.value)
  )
    return null;
  return (
    <div className="space-y-2">
      <AdapterSetting
        field={field}
        value={settings.values[field.key]}
        disabled={disabled}
        change={(value) => change(field.key, value)}
      />
      <p className="text-xs text-muted">
        Choose who answers plain text sent during a call. Attached files always use the text model.
        Changes apply to the next call.
      </p>
    </div>
  );
}

function resetLabel(part: Part, scopedLanguage: boolean) {
  if (part === 'models') return 'Reset call model settings';
  return scopedLanguage ? 'Reset voice options' : 'Reset voice';
}

function ModelSaveStatus({ notice, failed }: { notice: string; failed: boolean }) {
  return (
    <p
      role={failed ? 'alert' : 'status'}
      className={`sticky top-0 z-10 bg-bg py-2 text-sm ${failed ? 'text-bad' : 'text-muted'}`}
    >
      {notice}
    </p>
  );
}

function renderReasoning(settings: LiveSettings, save: LivePreferences['save'], disabled: boolean) {
  const selection = reasoningSettings(settings);
  if (!selection) return null;
  const timing = reasoningTiming(settings);
  return (
    <section className="space-y-3">
      <h4 className="text-sm font-medium">Call reasoning</h4>
      <p className="text-xs text-muted">
        When the voice model asks for help, this text model can reason through a request or use
        tools. The voice model still listens and speaks. Provider usage may incur costs.
      </p>
      <ReasoningTiming {...timing} />
      <ReasoningControls settings={selection} save={save} disabled={disabled} />
      {!timing.deferred && <ReasoningStatus result={settings.call} settings={selection} />}
    </section>
  );
}

function LanguageOptions({
  settings,
  save,
  disabled,
  folder,
}: {
  settings: NonNullable<LiveSettings['language']>;
  save: LivePreferences['save'];
  disabled: boolean;
  folder: string | undefined;
}) {
  if (settings.preferences)
    return (
      <ScopedLanguageSetting
        settings={settings}
        preferences={settings.preferences}
        disabled={disabled}
        save={save}
        folder={folder}
      />
    );
  return (
    <LanguageSetting
      key={settings.value}
      settings={settings}
      disabled={disabled}
      save={(language) => save({ language })}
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
  models,
}: {
  part: Part;
  settings: LiveSettings['adapters'][number];
  disabled: boolean;
  change: (key: string, value: AdapterSettingValue | undefined) => void;
  language: ReactNode;
  reasoning: ReactNode;
  models: ReactNode;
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
          (field) =>
            field.key !== 'typedInput' && !isReasoning(field) && (field.group ?? 'voice') === id,
        );
        const heading = id === 'voice' && part === 'models' ? 'Model' : title;
        return (
          <Fragment key={id}>
            {(fields.length > 0 || (id === 'voice' && language)) && (
              <section className="space-y-3">
                <h4 className="text-xs font-medium text-muted">{heading}</h4>
                {id === 'voice' && language}
                {fields.map((field) =>
                  field.key === 'model' && field.customChoice ? (
                    <VoiceModel
                      key={`model:${settings.values['model'] ?? ''}`}
                      field={field}
                      value={String(settings.values['model'] ?? '')}
                      disabled={disabled}
                      change={(value) => change('model', value)}
                    />
                  ) : (
                    <AdapterSetting
                      key={field.key}
                      field={field}
                      value={settings.values[field.key]}
                      disabled={disabled}
                      change={(value) => change(field.key, value)}
                    />
                  ),
                )}
              </section>
            )}
            {id === 'voice' && reasoning}
            {id === 'voice' && models}
          </Fragment>
        );
      })}
      <SettingSources fields={visible} origins={settings.origins} />
    </>
  );
}

function SettingSources({ fields, origins }: { fields: Field[]; origins: Record<string, string> }) {
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Setting sources</summary>
      <dl className="grid grid-cols-2 gap-3 text-xs text-muted">
        {fields.map(({ key, label }) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd className="break-words">
              {origins[key] === 'browser-settings' ? 'Saved in Settings' : origins[key]}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
