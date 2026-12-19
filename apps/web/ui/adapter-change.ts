import type { AdapterSettingValue, AdapterSettingsValues, LiveSettings } from '@ovh/core/contracts';
import type { LivePreferences } from './live-preferences';

export type CurrentAdapter = LiveSettings['adapters'][number];

/** The selected adapter, or undefined while the settings do not list it. */
export function findAdapter(settings: LiveSettings): CurrentAdapter | undefined {
  return settings.adapters.find(({ descriptor }) => descriptor.id === settings.selected);
}

/** Saves the adapter's overrides. A value equal to the default removes its override. */
export function adapterChange(
  settings: LiveSettings,
  current: CurrentAdapter,
  save: LivePreferences['save'],
) {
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
  return { saveFields, change };
}
