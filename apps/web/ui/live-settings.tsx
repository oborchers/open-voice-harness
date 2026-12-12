import { useState } from 'react';
import type {
  AdapterSettingValue,
  AdapterSettingsValues,
  LiveSettings,
  LiveSettingsInput,
} from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { AdapterSetting } from './adapter-setting';
import { SettingSelect } from './setting-select';
import { SettingsFooter, useSaveStatus } from './settings-status';

export function LiveOptions({
  initial,
  api,
  env,
}: {
  initial: LiveSettings;
  api: Api;
  env: BrowserEnv;
}) {
  const [settings, setSettings] = useState(initial);
  const status = useSaveStatus(env, 'Voice settings could not be saved. Try again.');
  const current = settings.adapters.find(({ descriptor }) => descriptor.id === settings.selected)!;
  const save = (value: LiveSettingsInput) =>
    void status.run(async () => {
      setSettings(await api.saveLiveSettings(value));
    });
  const saveFields = (values: AdapterSettingsValues) => {
    save({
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
  return (
    <section aria-labelledby="live-settings-heading" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        <div>
          <h3 id="live-settings-heading" className="font-medium">
            Voice and model
          </h3>
          <p className="mt-1 text-sm text-muted">Changes apply to your next call.</p>
        </div>
        <SettingSelect
          label="Provider"
          value={settings.selected}
          options={settings.adapters.map(({ descriptor, selectable }) => ({
            value: descriptor.id,
            label: selectable ? descriptor.label : `${descriptor.label} (configure in profile)`,
            disabled: !selectable,
          }))}
          change={(adapter) => save({ adapter })}
          disabled={status.busy}
        />
        <AdapterFields settings={current} disabled={status.busy} change={change} />
      </div>
      <SettingsFooter
        status={status}
        reset={() => saveFields({})}
        disabled={!Object.keys(current.overrides).length}
      />
    </section>
  );
}

const groups = [
  { id: 'voice', title: 'Model and voice' },
  { id: 'limits', title: 'Limits' },
  { id: 'detection', title: 'Turn detection' },
] as const;

function AdapterFields({
  settings,
  disabled,
  change,
}: {
  settings: LiveSettings['adapters'][number];
  disabled: boolean;
  change: (key: string, value: AdapterSettingValue) => void;
}) {
  const visible = settings.descriptor.settings.filter(
    ({ visibleWhen }) => !visibleWhen || settings.values[visibleWhen.key] === visibleWhen.value,
  );
  return (
    <>
      {settings.issues.map((issue) => (
        <p key={issue} className="text-sm text-muted">
          {issue}
        </p>
      ))}
      {groups.map(({ id, title }) => {
        const fields = visible.filter((field) => (field.group ?? 'voice') === id);
        return fields.length ? (
          <section key={id} className="space-y-3">
            <h4 className="text-xs font-medium text-muted">{title}</h4>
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
        ) : null;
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
