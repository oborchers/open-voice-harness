import { useEffect, useState } from 'react';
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
  const refreshKey = JSON.stringify([
    live ?? viewed,
    calling,
    connected,
    section,
    displayedCall?.id,
    displayedCall?.state,
    callStatusRevision,
  ]);
  const loaded = useLoaded(() => api.liveSettings(false), true, refreshKey);
  const { replace } = loaded;
  const { catalog, refreshCatalog } = useVoiceCatalog(api, replace);
  const settings = loaded.data?.value;
  const status = useSaveStatus(env, (error) =>
    error instanceof ApiError && error.reason
      ? error.reason
      : 'Settings could not be saved. Try again.',
  );
  const save = (value: LiveSettingsInput) =>
    void status.run(async () => {
      replace(await api.saveLiveSettings(value, false));
    });
  const result = settings?.call;
  const watchId =
    result?.status === 'applied' || result?.status === 'pending' ? result.changeId : undefined;
  useEffect(() => {
    if (!calling || status.busy || catalog === 'loading' || !watchId) return;
    let current = true;
    let reading = false;
    let ticks = 0;
    const stop = env.every(1000, () => {
      if (++ticks === 15) stop();
      if (reading) return;
      reading = true;
      void api
        .liveSettings(false)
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
  }, [api, env, calling, status.busy, watchId, replace, catalog]);
  return {
    loaded,
    textChoice: workspace.textChoice,
    settings,
    status: { ...status, busy: status.busy || catalog === 'loading' },
    save,
    displayedCall,
    catalog,
    refreshCatalog,
    loadCatalog: refreshCatalog,
  };
}

function useVoiceCatalog(
  api: Api,
  replace: (value: Awaited<ReturnType<Api['liveSettings']>>) => void,
) {
  const [catalog, setCatalog] = useState<'loading' | 'failed'>();
  return {
    catalog,
    async refreshCatalog(this: void) {
      setCatalog('loading');
      try {
        replace(await api.liveSettings(true));
        setCatalog(undefined);
      } catch {
        setCatalog('failed');
      }
    },
  };
}

export type LivePreferences = ReturnType<typeof useLivePreferences>;
