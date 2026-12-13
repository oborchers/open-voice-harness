import { useEffect } from 'react';
import type { LiveSettingsInput } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { useLoaded } from './settings/loaded';
import { useSaveStatus } from './settings-status';

export function useLivePreferences(
  api: Api,
  env: BrowserEnv,
  context: { calling: boolean; refreshKey: string },
) {
  const { calling, refreshKey } = context;
  const loaded = useLoaded(() => api.liveSettings(), true, refreshKey);
  const settings = loaded.data?.value;
  const status = useSaveStatus(env, 'Voice settings could not be saved. Try again.');
  const save = (value: LiveSettingsInput) =>
    void status.run(async () => {
      loaded.replace(await api.saveLiveSettings(value));
    });
  const result = settings?.call;
  const watchId =
    result?.status === 'applied' || result?.status === 'pending' ? result.changeId : undefined;
  const { replace } = loaded;
  useEffect(() => {
    if (!calling || status.busy || !watchId) return;
    let current = true;
    let reading = false;
    let ticks = 0;
    const stop = env.every(1000, () => {
      if (++ticks === 15) stop();
      if (reading) return;
      reading = true;
      void api
        .liveSettings()
        .then(
          (next) => {
            if (!current) return;
            replace(next);
          },
          () => {},
        )
        .finally(() => {
          reading = false;
        });
    });
    return () => {
      current = false;
      stop();
    };
  }, [api, env, calling, status.busy, watchId, replace]);
  return { loaded, settings, status, save };
}

export type LivePreferences = ReturnType<typeof useLivePreferences>;
