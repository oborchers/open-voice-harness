import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UpdateSettings } from '@ovh/core/contracts';
import type { Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { useSaveStatus } from '../settings-status';
import { LoadResult } from './loaded';
import { settingsQueries } from '../settings-queries';

const releaseStatus = {
  disabled: 'Update checks are off.',
  checking: 'Checking for a newer release…',
  unavailable: 'Could not check for updates. Check the server’s internet connection.',
  current: 'No newer release found.',
};

function VersionStatus({ settings }: { settings: UpdateSettings }) {
  return (
    <div className="space-y-2 border-b border-line pb-4 text-sm">
      <p className="font-medium wrap-anywhere">Running version {settings.runningVersion}</p>
      <div role="status" className="space-y-1 wrap-anywhere">
        {settings.status === 'available' ? (
          <>
            <p className="font-medium">Update available: {settings.availableVersion}</p>
            <p className="text-muted">{settings.instructions}</p>
          </>
        ) : (
          <p className="text-muted">{releaseStatus[settings.status]}</p>
        )}
      </div>
    </div>
  );
}

export function Updates({ api, env, signIn }: { api: Api; env: BrowserEnv; signIn: string }) {
  const client = useQueryClient();
  const query = settingsQueries.updates(api);
  // Each answer is a new object, so an unchanged "checking" schedules the next read too.
  const loaded = useQuery({ ...query, structuralSharing: false });
  const { data, isError, refetch } = loaded;
  const save = useSaveStatus(env, 'Update check setting could not be saved. Try again.');
  useEffect(() => {
    if (isError || save.busy || data?.status !== 'checking') return;
    return env.later(() => void refetch(), 500);
  }, [data, env, isError, refetch, save.busy]);
  return (
    <LoadResult state={loaded} signIn={signIn}>
      {(settings) => (
        <div className="space-y-3">
          <VersionStatus settings={settings} />
          <label className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
              checked={settings.enabled}
              aria-disabled={save.busy}
              aria-describedby="update-check-detail"
              onChange={(event) => {
                if (save.busy) return;
                const enabled = event.currentTarget.checked;
                void save.run(async () => {
                  const next = await api.saveUpdateSettings({ enabled });
                  await client.cancelQueries({ queryKey: query.queryKey });
                  client.setQueryData(query.queryKey, next);
                });
              }}
            />
            Check for updates
          </label>
          <p id="update-check-detail" className="text-sm text-muted">
            This server contacts GitHub when you open Updates. It only reads release information.
            This setting applies to everyone using this server.
          </p>
          <p className="text-sm text-muted">
            Your data stays in the OVH home after an update. To restore older data, read “Restore
            old data after an update” (docs/restore-after-update.md) in the OVH repository.
          </p>
          {save.notice && (
            <p
              role={save.failed ? 'alert' : 'status'}
              className={save.failed ? 'text-sm text-bad' : 'text-sm text-muted'}
            >
              {save.notice}
            </p>
          )}
        </div>
      )}
    </LoadResult>
  );
}
