import { useState } from 'react';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';
import type { McpServerStatus, McpSettings, McpToolPermissions } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { Button } from '../button';
import { LoadResult, useLoaded } from './loaded';
import { McpConnectionForm, useConnectionForm } from './mcp-connection-form';
import { McpPermissions } from './mcp-permissions';
import { McpSelection } from './mcp-selection';
import { McpServerControls } from './mcp-server-controls';
import { ToolReloadFeedback, useToolReload } from './mcp-tool-reload';

type Props = { api: Api; env: BrowserEnv; calling: boolean; signIn: string };
type Action = 'sign-in' | 'sign-out';

const statusText = {
  ok: 'Reachable',
  'needs auth': 'Authentication required',
  error: 'Connection failed',
};
const statusColor = { ok: 'text-accent', 'needs auth': 'text-warn', error: 'text-bad' };
const transportText = {
  stdio: 'Local command',
  http: 'HTTP address',
  unsupported: 'Unsupported transport',
};
const sourceText = {
  settings: 'Browser settings · This working folder',
  global: 'OVH configuration · Global',
  project: 'OVH configuration · Trusted project',
  codex: 'Imported from Codex',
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

function showsLoadedConnection({ restartRequired, activeTarget }: McpServerStatus) {
  return !restartRequired || Boolean(activeTarget);
}

function ServerRow({
  server,
  api,
  busy,
  act,
  refresh,
  canManage,
  permissions,
}: {
  server: McpServerStatus;
  api: Api;
  busy: boolean;
  act: (action: Action, name: string) => void;
  refresh: () => void;
  canManage: boolean;
  permissions: McpToolPermissions | undefined;
}) {
  const { name, selected, transport, oauth } = server;
  const enabled = server.enabled !== false;
  const reload = useToolReload(api, name, refresh);
  const canDiscover = !permissions || permissions.discover === 'allowed';
  const canReload = enabled && selected && transport !== 'unsupported' && canDiscover;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-3.5">
      <ServerDetails server={server} />
      <ServerActions server={server} canReload={canReload} busy={busy} reload={reload} act={act} />
      {canManage && (
        <div className="w-full">
          <McpSelection api={api} server={server} refresh={refresh} busy={busy || reload.busy} />
        </div>
      )}
      {canManage && (
        <McpServerControls api={api} server={server} refresh={refresh} busy={busy || reload.busy} />
      )}
      {enabled && selected && transport !== 'unsupported' && !canDiscover && (
        <p className="w-full text-sm text-muted">
          Allow discovery in{' '}
          <a className="text-accent underline" href="#mcp-tool-permissions">
            Tool permissions
          </a>{' '}
          to reload this catalog.
        </p>
      )}
      <ToolReloadFeedback
        {...reload}
        enabled={enabled && selected}
        oauth={oauth}
        tools={server.tools}
      />
    </li>
  );
}

function ServerActions({
  server,
  canReload,
  busy,
  reload,
  act,
}: {
  server: McpServerStatus;
  canReload: boolean;
  busy: boolean;
  reload: ReturnType<typeof useToolReload>;
  act: (action: Action, name: string) => void;
}) {
  const { name, oauth, status, signedIn } = server;
  const canSignIn = oauth && showsLoadedConnection(server);
  if (!canReload && !canSignIn) return null;
  return (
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
      {canSignIn && (!signedIn || status === 'needs auth') && (
        <Button
          variant="primary"
          aria-label={`Sign in to ${name}`}
          disabled={busy}
          onClick={() => act('sign-in', name)}
        >
          Sign in
        </Button>
      )}
      {canSignIn && signedIn && (
        <Button
          aria-label={`Sign out of ${name}`}
          disabled={busy}
          onClick={() => act('sign-out', name)}
        >
          Sign out
        </Button>
      )}
    </div>
  );
}

function ServerDetails({ server }: { server: McpServerStatus }) {
  const { name, status, selected, sourcePath, transport, signedIn, expiresAt } = server;
  const enabled = server.enabled !== false;
  const checked = server.checked ?? transport === 'http';
  return (
    <div className="min-w-0 flex-1 basis-48 space-y-1">
      <h3 className="break-all text-sm font-medium">{name}</h3>
      <p className="text-xs text-muted">
        <span className={`font-medium ${enabled && checked ? statusColor[status] : 'text-muted'}`}>
          {!enabled
            ? 'Disabled'
            : checked || status === 'error'
              ? statusText[status]
              : transport === 'stdio'
                ? 'Configured'
                : 'No live connection check'}
        </span>
        {' · '}
        {transportText[transport]}
      </p>
      <p className="text-sm">{selected ? 'Selected for calls' : 'Excluded from calls'}</p>
      {server.source && <p className="text-xs text-muted">{sourceText[server.source]}</p>}
      {server.source !== 'settings' && (
        <code className="block break-all text-xs text-muted">{sourcePath}</code>
      )}
      <ConnectionTarget server={server} />
      {server.selectedAfterRestart !== undefined && (
        <p className="text-xs text-warn">
          {server.selectedAfterRestart
            ? 'Selected after restart.'
            : 'Select the new connection after restart to use it in calls.'}
        </p>
      )}
      {signedIn && showsLoadedConnection(server) && <GrantStatus expiresAt={expiresAt} />}
    </div>
  );
}

function ConnectionTarget({ server }: { server: McpServerStatus }) {
  if (!server.restartRequired)
    return (
      server.activeTarget && <code className="block break-all text-xs">{server.activeTarget}</code>
    );
  return (
    <div className="space-y-1 text-xs text-muted">
      {server.activeTarget && (
        <p>
          Loaded target <code className="break-all">{server.activeTarget}</code>
        </p>
      )}
      {server.savedTarget && (
        <p>
          Saved target <code className="break-all">{server.savedTarget}</code>
        </p>
      )}
      {server.activeTarget && (
        <p>
          Reload Tools uses the loaded target.{server.oauth && ' Sign-in applies to that target.'}
        </p>
      )}
      <p className="text-warn">
        {server.savedTarget
          ? 'The saved connection takes effect after a server restart.'
          : 'The source was removed. The loaded connection remains until a server restart.'}
      </p>
    </div>
  );
}

function Configuration({ settings }: { settings: McpSettings }) {
  return (
    <details className="space-y-2 text-sm text-muted">
      <summary className="min-h-11 cursor-pointer py-3 hover:text-ink">
        Configuration sources
      </summary>
      <p>
        File changes take effect after a server restart. The active configuration can limit which
        servers are available.
      </p>
      <ul className="space-y-1 pl-3">
        {[...settings.configFiles, settings.profileFile].map((path) => (
          <li key={path}>
            <code className="break-all text-xs">{path}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function McpServers({ api, env, signIn, calling }: Props) {
  const [result, setResult] = useState(() => new URLSearchParams(env.route.search()).get('signin'));
  const [busy, setBusy] = useState(false);
  const state = useLoaded(() => api.mcpSettings(), true, calling ? 'call' : 'idle');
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
    <LoadResult state={state} signIn={signIn}>
      {(settings, reload) => (
        <ConfiguredServers
          api={api}
          settings={settings}
          reload={reload}
          result={result}
          busy={busy}
          calling={calling}
          act={(action, name) => void act(action, name, reload)}
        />
      )}
    </LoadResult>
  );
}

function ConfiguredServers({
  api,
  settings,
  reload,
  result,
  busy,
  calling,
  act,
}: {
  api: Api;
  settings: McpSettings;
  reload: () => void;
  result: string | null;
  busy: boolean;
  calling: boolean;
  act: (action: Action, name: string) => void;
}) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Choose which tool servers this working folder can use in calls. Checking an address or
        signing in leaves the server selection unchanged.
      </p>
      <McpFeedback
        result={result}
        busy={busy}
        calling={
          calling &&
          settings.servers.some(
            (server) => server.oauth && (!server.signedIn || server.status === 'needs auth'),
          )
        }
        configError={settings.configError}
      />
      {settings.canManage && <AddConnection api={api} busy={busy} refresh={reload} />}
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
              act={act}
              canManage={settings.canManage === true}
              permissions={settings.permissions}
              refresh={reload}
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No MCP servers configured.</p>
      )}
      {settings.permissions && (
        <McpPermissions
          api={api}
          permissions={settings.permissions}
          canManage={settings.canManage === true}
          selected={settings.servers.filter(({ selected }) => selected).map(({ name }) => name)}
          refresh={reload}
        />
      )}
      <Button disabled={busy} onClick={reload}>
        Refresh status
      </Button>
      {!settings.canManage && (
        <p className="text-sm text-muted">
          To change connections, selection or tool permissions, open Settings directly on the server
          computer.
        </p>
      )}
      <Configuration settings={settings} />
    </div>
  );
}

function AddConnection({ api, busy, refresh }: { api: Api; busy: boolean; refresh: () => void }) {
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
