import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { McpSettings } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { Button } from '../button';
import { LoadResult } from './loaded';
import { settingsQueries } from '../settings-queries';
import { McpPermissions } from './mcp-permissions';
import { type Action, ServerRow } from './mcp-server-row';
import { AddConnection, McpFeedback } from './mcp-add-connection';

type Props = { api: Api; env: BrowserEnv; calling: boolean; signIn: string };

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
  const state = useQuery(settingsQueries.mcp(api));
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
