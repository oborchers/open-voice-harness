import { useState } from 'react';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';
import type { McpServerStatus, McpSettings } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { Button } from '../button';
import { Loaded } from './loaded';
import { ToolReloadFeedback, useToolReload } from './mcp-tool-reload';

type Props = { api: Api; env: BrowserEnv; calling: boolean; signIn: string };
type Action = 'sign-in' | 'sign-out';

const statusText = { ok: 'OK', 'needs auth': 'Needs auth', error: 'Error' };
const statusColor = { ok: 'text-accent', 'needs auth': 'text-warn', error: 'text-bad' };
const transportText = {
  stdio: 'Local command',
  http: 'HTTP',
  unsupported: 'Unsupported transport',
};

function GrantStatus({ expiresAt }: { expiresAt: number | undefined }) {
  const expiry = expiresAt === undefined ? undefined : new Date(expiresAt);
  return (
    <p className="text-xs text-muted">
      Signed in
      {expiry && (
        <>
          {' · Access token expires '}
          <time dateTime={expiry.toISOString()}>{expiry.toLocaleString()}</time>
        </>
      )}
    </p>
  );
}

function ServerRow({
  server,
  api,
  busy,
  act,
}: {
  server: McpServerStatus;
  api: Api;
  busy: boolean;
  act: (action: Action, name: string) => void;
}) {
  const { name, status, selected, sourcePath, transport, oauth, signedIn, expiresAt } = server;
  const reload = useToolReload(api, name);
  const canReload = selected && transport !== 'unsupported';
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3.5">
      <div className="min-w-0 flex-1 basis-48 space-y-1">
        <h3 className="break-all text-sm font-medium">{name}</h3>
        <p className="text-xs text-muted">
          <span className={`font-medium ${statusColor[status]}`}>{statusText[status]}</span>
          {' · '}
          {transportText[transport]}
          {!selected && ' · Inactive in this profile'}
        </p>
        <code className="block break-all text-xs text-muted">{sourcePath}</code>
        {signedIn && <GrantStatus expiresAt={expiresAt} />}
      </div>
      {(canReload || oauth) && (
        <div className="flex flex-wrap gap-2">
          {canReload && (
            <Button
              aria-label={`Reload Tools for ${name}`}
              aria-disabled={busy || reload.busy}
              className="aria-disabled:cursor-default aria-disabled:opacity-50"
              onClick={() => {
                if (!busy) void reload.reload();
              }}
            >
              Reload Tools
            </Button>
          )}
          {oauth && status === 'needs auth' && (
            <Button
              variant="primary"
              aria-label={`Sign in to ${name}`}
              disabled={busy}
              onClick={() => act('sign-in', name)}
            >
              Sign in
            </Button>
          )}
          {signedIn && (
            <Button
              aria-label={`Sign out of ${name}`}
              disabled={busy}
              onClick={() => act('sign-out', name)}
            >
              Sign out
            </Button>
          )}
        </div>
      )}
      {canReload && <ToolReloadFeedback {...reload} />}
    </li>
  );
}

function Configuration({ settings }: { settings: McpSettings }) {
  return (
    <div className="space-y-2 text-sm text-muted">
      <p>
        Edit these files on the server to change the list or select servers for this profile.
        Restart Open Voice Harness to apply the changes.
      </p>
      <ul className="space-y-1">
        {[...settings.configFiles, settings.profileFile].map((path) => (
          <li key={path}>
            <code className="break-all text-xs">{path}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function McpServers({ api, env, signIn, calling }: Props) {
  const [result, setResult] = useState(() => new URLSearchParams(env.route.search()).get('signin'));
  const [busy, setBusy] = useState(false);
  async function act(action: Action, server: string, reload: () => void) {
    setBusy(true);
    setResult(null);
    try {
      if (action === 'sign-in') {
        env.route.navigate((await api.mcpSignIn(server)).authorizationUrl);
      } else {
        await api.mcpSignOut(server);
        setResult('signed-out');
        reload();
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setResult('lock-failed');
      else setResult(action === 'sign-in' ? 'start-failed' : 'sign-out-failed');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Loaded load={() => api.mcpSettings()} signIn={signIn}>
      {(settings, reload) => (
        <div className="space-y-4">
          <McpFeedback
            result={result}
            busy={busy}
            calling={
              calling &&
              settings.servers.some((server) => server.oauth && server.status === 'needs auth')
            }
            configError={settings.configError}
          />
          {settings.servers.length ? (
            <ul
              aria-label="Configured servers"
              className="divide-y divide-line rounded-xl border border-line"
            >
              {settings.servers.map((server) => (
                <ServerRow
                  key={server.name}
                  api={api}
                  server={server}
                  busy={busy}
                  act={(action, name) => void act(action, name, reload)}
                />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No MCP servers configured.</p>
          )}
          <Button disabled={busy} onClick={reload}>
            Refresh status
          </Button>
          <Configuration settings={settings} />
        </div>
      )}
    </Loaded>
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

function McpFeedback({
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
