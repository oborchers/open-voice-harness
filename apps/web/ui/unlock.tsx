import type { CapabilitySettings } from '@ovh/core/contracts';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ApiError, type Api } from '../platform/api';
import { Button } from './button';
import type { Unlock } from './unlock-kit';

function reasonOf(error: unknown): string {
  return error instanceof ApiError && error.reason
    ? error.reason
    : 'That did not work. Check that OVH is running and try again.';
}

function useUnlock(api: Api, openKeys: () => void) {
  const [settings, setSettings] = useState<CapabilitySettings>();
  const [loadError, setLoadError] = useState<'remote' | 'failed'>();
  const [notice, setNotice] = useState<{ text: string; failed: boolean }>();
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string>();
  const load = useCallback(() => {
    setLoadError(undefined);
    void api.capabilities().then(setSettings, (error: unknown) => {
      setLoadError(error instanceof ApiError && error.status === 403 ? 'remote' : 'failed');
    });
  }, [api]);
  useEffect(load, [load]);
  const run = (work: () => Promise<CapabilitySettings>) => {
    setBusy(true);
    setNotice({ text: 'Saving…', failed: false });
    void work()
      .then(
        (next) => {
          setSettings(next);
          setNotice({ text: next.pending ? 'Saved, not applied yet' : 'Saved', failed: false });
        },
        (error: unknown) => setNotice({ text: reasonOf(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  const unlock: Unlock = {
    busy,
    secret,
    openKeys,
    change: (change) => run(() => api.changeCapabilities(change)),
    selectAgent: (agent) => run(() => api.selectAgent(agent)),
    checkAgent: (agent) => api.checkAgent(agent),
    token: (change) => {
      setSecret(undefined);
      run(async () => {
        const result = await api.codingAgentToken(change);
        setSecret(result.token);
        return result.settings;
      });
    },
  };
  return {
    settings,
    loadError,
    notice,
    load,
    unlock,
    apply: () => run(() => api.applyCapabilities()),
  };
}

/** Loads the unlock settings for one page and keeps Apply within reach. */
export function UnlockPanel({
  api,
  openKeys,
  readOnly,
  children,
}: {
  api: Api;
  openKeys: () => void;
  readOnly: ReactNode;
  children: (settings: CapabilitySettings, unlock: Unlock) => ReactNode;
}) {
  const { settings, loadError, notice, load, unlock, apply } = useUnlock(api, openKeys);
  if (loadError === 'remote') return readOnly;
  if (loadError)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-bad">
          These settings could not be loaded.
        </p>
        <Button onClick={load}>Try again</Button>
      </div>
    );
  if (!settings)
    return (
      <p role="status" className="text-sm text-muted">
        Loading…
      </p>
    );
  return (
    <>
      <p className="text-xs break-all text-muted">Changes are saved to {settings.file}.</p>
      {children(settings, unlock)}
      <footer
        className={`sticky bottom-0 bg-bg ${settings.pending || notice ? 'border-t border-line py-3' : ''}`}
      >
        {settings.pending && (
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-sm text-warn">
              Saved, not applied yet. {settings.busy ?? 'Apply to use the new settings.'}
            </p>
            <Button variant="primary" size="sm" disabled={unlock.busy} onClick={apply}>
              Apply
            </Button>
          </div>
        )}
        <p
          role={notice?.failed ? 'alert' : 'status'}
          className={`text-xs ${notice?.failed ? 'text-bad' : 'text-muted'}`}
        >
          {notice?.text}
        </p>
      </footer>
    </>
  );
}
