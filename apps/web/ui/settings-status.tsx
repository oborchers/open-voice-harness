import { useEffect, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';

export function useSaveStatus(env: BrowserEnv, error: string) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (notice !== 'Saved') return;
    return env.every(2000, () => setNotice(''));
  }, [env, notice]);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    setNotice('Saving…');
    try {
      await work();
      setNotice('Saved');
    } catch {
      setFailed(true);
      setNotice(error);
    } finally {
      setBusy(false);
    }
  };
  return { busy, notice, failed, run };
}
export function SettingsFooter({
  status,
  reset,
  disabled = false,
  resetLabel = 'Reset to defaults',
}: {
  status: { busy: boolean; notice: string; failed: boolean };
  reset?: () => void;
  disabled?: boolean;
  resetLabel?: string;
}) {
  return (
    <footer className="flex min-h-14 items-center justify-between gap-3 border-t border-line pt-3">
      <p
        role={status.failed ? 'alert' : 'status'}
        className={`min-w-0 text-xs ${status.failed ? 'text-bad' : 'text-muted'}`}
      >
        {status.notice || 'Changes save automatically'}
      </p>
      {reset && (
        <Button variant="ghost" size="sm" disabled={status.busy || disabled} onClick={reset}>
          {resetLabel}
        </Button>
      )}
    </footer>
  );
}
