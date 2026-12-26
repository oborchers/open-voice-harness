import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CallStatus, LiveSettingsInput } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { useModelCatalog } from './model-catalog';
import { saveSetting, settingsQueries } from './settings-queries';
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
  const client = useQueryClient();
  const query = settingsQueries.live(api);
  const loaded = useQuery(query);
  const workingSound = useWorkingSound(api, env);
  const { catalog, loadCatalog, refreshCatalog, invalidateCatalog } = useModelCatalog(
    api,
    JSON.stringify([workspace.folder, workspace.signInRequired]),
  );
  useEffect(() => {
    if (section === 'models' || section === '') void loadCatalog();
  }, [section, loadCatalog]);
  const status = useSaveStatus(env, (error) =>
    error instanceof ApiError && error.reason
      ? error.reason
      : 'Settings could not be saved. Try again.',
  );
  const save = (value: LiveSettingsInput) =>
    void status.run(async () => {
      invalidateCatalog();
      await saveSetting(client, query, () => api.saveLiveSettings(value, false));
    });
  return {
    loaded,
    workingSound,
    textChoice: workspace.textChoice,
    settings: loaded.data,
    status: { ...status, busy: status.busy || catalog === 'loading' },
    save,
    displayedCall,
    catalog,
    refreshCatalog,
    loadCatalog,
    voiceQuery: (adapter: string) => (language: string | undefined) =>
      settingsQueries.voices(api, adapter, language),
  };
}

export type LivePreferences = ReturnType<typeof useLivePreferences>;
