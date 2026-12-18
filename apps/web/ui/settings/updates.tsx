import { useEffect } from 'react';
import type { UpdateSettings } from '@ovh/core/contracts';
import type { Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { useSaveStatus } from '../settings-status';
import { LoadResult, useLoaded } from './loaded';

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
  const loaded = useLoaded(() => api.updateSettings());
  const { data, failed, reload, replace } = loaded;
  const save = useSaveStatus(env, 'Update check setting could not be saved. Try again.');
  useEffect(() => {
    if (failed || save.busy || data?.value.status !== 'checking') return;
    return env.later(reload, 500);
  }, [data, env, failed, reload, save.busy]);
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
                void save.run(async () => replace(await api.saveUpdateSettings({ enabled })));
              }}
            />
            Check for updates
          </label>
          <p id="update-check-detail" className="text-sm text-muted">
            This server contacts GitHub when you open Updates. It only reads release information.
            This setting applies to everyone using this server.
          </p>
          <p className="text-sm text-muted">
            Your data stays in the OVH home after an update.{' '}
            <a
              href="https://github.com/oborchers/open-voice-harness/blob/main/docs/restore-after-update.md"
              className="text-accent underline"
              target="_blank"
              rel="noreferrer"
            >
              Restore old data after an update
            </a>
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
