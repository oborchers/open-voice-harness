import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { EarconChoice, EarconSettings } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { soundChanges } from './earcon-choices';
import { saveSetting, settingsQueries } from './settings-queries';
import { useSaveStatus } from './settings-status';

/** Switching on returns to the profile's sound, or to the built-in one if the profile has none. */
function turnedOn(settings: EarconSettings): EarconChoice {
  const own = settings.defaults.assets?.['working'];
  return own && own !== 'off' ? own : 'stock';
}

/**
 * The working sound switch of the model panel. It reads and saves the same sound setting as
 * Settings, so both always agree. A running call follows it at once.
 */
export function useWorkingSound(api: Api, env: BrowserEnv) {
  const client = useQueryClient();
  const query = settingsQueries.earcons(api);
  const settings = useQuery(query).data;
  const status = useSaveStatus(env, 'Sounds could not be saved. Try again.');
  if (!settings) return;
  const sounds = settings.values.enabled ?? true;
  const save = (on: boolean) =>
    void status.run(async () => {
      const working: EarconChoice = on ? turnedOn(settings) : 'off';
      const assets = { ...settings.values.assets, working };
      const value = soundChanges({ ...settings.values, assets }, settings.defaults);
      await saveSetting(client, query, () => api.saveEarconSettings(value));
    });
  return {
    checked: sounds && settings.values.assets?.['working'] !== 'off',
    disabled: !sounds || status.busy,
    error: status.failed ? status.notice : undefined,
    change: save,
  };
}
