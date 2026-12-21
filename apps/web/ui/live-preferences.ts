import { useEffect } from 'react';
import type { CallStatus, LiveSettingsInput } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { useLoaded } from './settings/loaded';
import { useModelCatalog } from './model-catalog';
import { useSaveStatus } from './settings-status';
import { useWorkingSound } from './working-sound';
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
  const workingSound = useWorkingSound(api, env, refreshKey);
  const { replace } = loaded;
  const { catalog, loadCatalog, refreshCatalog, invalidateCatalog } = useModelCatalog(
    api,
    replace,
    JSON.stringify([workspace.folder, workspace.signInRequired]),
  );
  useEffect(() => {
    if (section === 'models' || section === '') void loadCatalog();
  }, [section, loadCatalog]);
  const settings = loaded.data?.value;
  useTextChoiceRefresh(settings, workspace.textChoice.reload);
  const status = useSaveStatus(env, (error) =>
    error instanceof ApiError && error.reason
      ? error.reason
      : 'Settings could not be saved. Try again.',
  );
  const save = (value: LiveSettingsInput) =>
    void status.run(async () => {
      invalidateCatalog();
      replace(await api.saveLiveSettings(value, false));
    });
  const result = settings?.call;
  const watchId =
    result?.status === 'applied' || result?.status === 'pending' ? result.changeId : undefined;
  useReasoningStatus(api, env, {
    calling,
    blocked: status.busy || catalog === 'loading',
    watchId,
    replace,
  });
  return {
    loaded,
    workingSound,
    textChoice: workspace.textChoice,
    settings,
    status: { ...status, busy: status.busy || catalog === 'loading' },
    save,
    displayedCall,
    catalog,
    refreshCatalog,
    loadCatalog,
  };
}

function useTextChoiceRefresh(
  settings: import('@ovh/core/contracts').LiveSettings | undefined,
  reload: () => void,
) {
  const model = settings?.typedInput?.model;
  useEffect(() => {
    if (model !== undefined) reload();
  }, [model, reload]);
}

export type LivePreferences = ReturnType<typeof useLivePreferences>;

function useReasoningStatus(
  api: Api,
  env: BrowserEnv,
  {
    calling,
    blocked,
    watchId,
    replace,
  }: {
    calling: boolean;
    blocked: boolean;
    watchId: string | undefined;
    replace: (value: Awaited<ReturnType<Api['liveSettings']>>) => void;
  },
) {
  useEffect(() => {
    if (!calling || blocked || !watchId) return;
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
  }, [api, env, calling, blocked, watchId, replace]);
}
