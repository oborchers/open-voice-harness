import type { CapabilitySettings } from '@ovh/core/contracts';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, type Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import type { Unlock } from './unlock-kit';
import { UnlockAgents } from './unlock-agents';
import { UnlockConnect } from './unlock-connect';
import { UnlockSearch } from './unlock-search';
import { UnlockTools } from './unlock-tools';

function reasonOf(error: unknown): string {
  return error instanceof ApiError && error.reason
    ? error.reason
    : 'That did not work. Check that OVH is running and try again.';
}

function useUnlock(api: Api) {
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
    change: (change) => run(() => api.changeCapabilities(change)),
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

export function UnlockOptions({ api, env }: { api: Api; env: BrowserEnv }) {
  const { settings, loadError, notice, load, unlock, apply } = useUnlock(api);
  if (loadError === 'remote')
    return (
      <p className="p-6 text-sm text-muted">
        These settings are only available on the computer that runs OVH, at its local address.
      </p>
    );
  if (loadError)
    return (
      <div className="space-y-3 p-6">
        <p role="alert" className="text-sm text-bad">
          These settings could not be loaded.
        </p>
        <Button onClick={load}>Try again</Button>
      </div>
    );
  if (!settings)
    return (
      <p role="status" className="p-6 text-sm text-muted">
        Loading…
      </p>
    );
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
        <p className="pt-4 text-xs break-all text-muted">
          Choices here are saved to {settings.file}, on top of your profile.toml.
        </p>
        <UnlockTools settings={settings} unlock={unlock} />
        <UnlockAgents settings={settings} unlock={unlock} />
        <UnlockSearch settings={settings} unlock={unlock} />
        <UnlockConnect settings={settings} unlock={unlock} env={env} />
      </div>
      <footer
        className={`shrink-0 px-6 ${settings.pending || notice ? 'border-t border-line py-3' : ''}`}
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
