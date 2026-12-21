import { useState } from 'react';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';
import { type Api } from '../../platform/api';
import { Button } from '../button';
import { McpConnectionForm, useConnectionForm } from './mcp-connection-form';

export function AddConnection({
  api,
  busy,
  refresh,
}: {
  api: Api;
  busy: boolean;
  refresh: () => void;
}) {
  const form = useConnectionForm();
  const [saved, setSaved] = useState(false);
  return (
    <>
      {form.open ? (
        <McpConnectionForm
          api={api}
          close={form.close}
          saved={() => {
            setSaved(true);
            form.close();
            refresh();
          }}
        />
      ) : (
        <Button
          ref={form.trigger}
          variant="primary"
          disabled={busy}
          onClick={() => {
            setSaved(false);
            form.show();
          }}
        >
          Add connection
        </Button>
      )}
      {saved && (
        <p role="status" className="text-sm text-accent">
          Connection saved. Select it for calls or check its saved address.
        </p>
      )}
    </>
  );
}

const feedback = new Map([
  ['ok', 'Sign-in complete.'],
  ['signed-out', 'Signed out.'],
  ['failed', 'Sign-in did not complete. Try again.'],
  ['lock-failed', mcpGrantLockTimeoutMessage],
  ['start-failed', 'Could not start sign-in. Check the server’s OAuth settings and try again.'],
  ['sign-out-failed', 'Could not sign out. Try again.'],
]);

export function McpFeedback({
  result,
  busy,
  calling,
  configError,
}: {
  result: string | null;
  busy: boolean;
  calling: boolean;
  configError: boolean;
}) {
  const message = result ? feedback.get(result) : undefined;
  const failed = result?.endsWith('failed');
  return (
    <>
      {message && (
        <p
          role={failed ? 'alert' : 'status'}
          className={failed ? 'text-sm text-bad' : 'text-sm text-accent'}
        >
          {message}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted">
          Working…
        </p>
      )}
      {calling && (
        <p className="text-sm text-warn">Starting sign-in opens the provider and ends this call.</p>
      )}
      {configError && (
        <p role="alert" className="text-sm text-bad">
          Some server settings could not be loaded. Check the configuration files.
        </p>
      )}
    </>
  );
}
