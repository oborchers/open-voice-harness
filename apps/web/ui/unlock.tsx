import type { CapabilitySettings } from '@ovh/core/contracts';
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, type Api } from '../platform/api';
import { Button } from './button';
import { saveSetting, settingsQueries } from './settings-queries';
import type { Unlock } from './unlock-kit';

function reasonOf(error: unknown): string {
  return error instanceof ApiError && error.reason
    ? error.reason
    : 'That did not work. Check that OVH is running and try again.';
}

function useUnlock(api: Api) {
  const client = useQueryClient();
  const query = settingsQueries.capabilities(api);
  const {
    data: settings,
    error,
    refetch,
  } = useQuery({
    ...query,
    // A task ends without an event for this page, so a kept agent is read again until it is free.
    refetchInterval: ({ state }) =>
      state.data?.agents.some(({ removalBlocked }) => removalBlocked) ? 3000 : false,
  });
  const remote = error instanceof ApiError && error.status === 403;
  const loadError: 'remote' | 'failed' | undefined = remote
    ? 'remote'
    : error && !settings
      ? 'failed'
      : undefined;
  const load = () => void refetch();
  const [notice, setNotice] = useState<{ text: string; failed: boolean }>();
  const [busy, setBusy] = useState(false);
  const run = (work: () => Promise<CapabilitySettings>) => {
    setBusy(true);
    setNotice({ text: 'Saving…', failed: false });
    let pending = false;
    void saveSetting(client, query, async () => {
      const next = await work();
      pending = next.pending;
      return next;
    })
      .then(
        () => setNotice(pending ? undefined : { text: 'Saved', failed: false }),
        (error: unknown) => setNotice({ text: reasonOf(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  const unlock: Unlock = {
    busy,
    change: (change) => run(() => api.changeCapabilities(change)),
    selectAgent: (agent) => run(() => api.selectAgent(agent)),
    checkAgent: (agent) => api.checkAgent(agent),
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
  readOnly,
  children,
  showFile = true,
  actions,
}: {
  api: Api;
  readOnly: ReactNode;
  children: (settings: CapabilitySettings, unlock: Unlock) => ReactNode;
  showFile?: boolean;
  actions?: (settings: CapabilitySettings | undefined, busy: boolean) => ReactNode;
}) {
  const state = useUnlock(api);
  return (
    <>
      <UnlockContent state={state} readOnly={readOnly} showFile={showFile}>
        {children}
      </UnlockContent>
      <UnlockFooter state={state}>
        {actions?.(state.loadError ? undefined : state.settings, state.unlock.busy)}
      </UnlockFooter>
    </>
  );
}

function UnlockContent({
  state,
  readOnly,
  showFile,
  children,
}: {
  state: ReturnType<typeof useUnlock>;
  readOnly: ReactNode;
  showFile: boolean;
  children: (settings: CapabilitySettings, unlock: Unlock) => ReactNode;
}) {
  const { settings, loadError, load, unlock } = state;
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
      {showFile && (
        <p className="text-xs break-all text-muted">Changes are saved to {settings.file}.</p>
      )}
      {children(settings, unlock)}
    </>
  );
}

function UnlockFooter({
  state,
  children,
}: {
  state: ReturnType<typeof useUnlock>;
  children: ReactNode;
}) {
  const { settings, notice, unlock, apply } = state;
  const pending = settings?.pending === true;
  return (
    <footer
      className={`sticky bottom-0 mt-2 space-y-2 bg-bg ${pending || notice || children ? 'border-t border-line py-3' : ''}`}
    >
      {pending && (
        <div className="flex items-center justify-between gap-3">
          <p role="status" className="text-sm text-warn">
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
      {children}
    </footer>
  );
}
