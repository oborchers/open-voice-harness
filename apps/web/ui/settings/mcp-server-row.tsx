import type { McpServerStatus, McpToolPermissions } from '@ovh/core/contracts';
import { type Api } from '../../platform/api';
import { Button } from '../button';
import { McpSelection } from './mcp-selection';
import { McpServerControls } from './mcp-server-controls';
import { ToolReloadFeedback, useToolReload } from './mcp-tool-reload';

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

export type Action = 'sign-in' | 'sign-out';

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

export function ServerRow({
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
