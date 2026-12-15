import { useEffect } from 'react';
import type { CallStatus, LiveSettingsInput } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { useLoaded } from './settings/loaded';
import { useSaveStatus } from './settings-status';
import type { Workspace } from './workspace';

export function useLivePreferences(
  api: Api,
  env: BrowserEnv,
  context: {
    workspace: Workspace;
    section: string | undefined;
    displayedCall: CallStatus['call'];
  },
) {
  const { workspace, section, displayedCall } = context;
  const { state, live, viewed, callStatusRevision } = workspace;
  const calling = workspace.calling || !!displayedCall;
  const connected = state.phase === 'active' && state.status !== 'reconnecting';
  const includeCatalog = section === '' || section === 'models' || section === 'voice';
  const refreshKey = JSON.stringify([
    live ?? viewed,
    calling,
    connected,
    section,
    displayedCall?.id,
    displayedCall?.state,
    callStatusRevision,
    includeCatalog,
  ]);
  const loaded = useLoaded(() => api.liveSettings(includeCatalog), true, refreshKey);
  const settings = loaded.data?.value;
  const status = useSaveStatus(env, (error) =>
    error instanceof ApiError && error.reason
      ? error.reason
      : 'Voice settings could not be saved. Try again.',
  );
  const save = (value: LiveSettingsInput) =>
    void status.run(async () => {
      loaded.replace(await api.saveLiveSettings(value, includeCatalog));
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
        .liveSettings(includeCatalog)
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
  }, [api, env, calling, status.busy, watchId, replace, includeCatalog]);
  return { loaded, settings, status, save, displayedCall };
}

export type LivePreferences = ReturnType<typeof useLivePreferences>;
