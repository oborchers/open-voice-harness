import { McpClient, type McpLogin } from '@ovh/tools';
import { mcpGrantLockTimeoutMessage, type McpSettings, type SessionId } from '@ovh/core/contracts';
import { mcpSettingsRoute, type McpSettingsControl } from '../ingress/mcp-settings';
import type { BrowserAuth } from '../ingress/browser-auth';
import type { RequestIdentity } from '../ingress/credentials';
import { removeMcpGrant, mcpRuntime } from '../platform/mcp-runtime';
import { McpGrantLockTimeout, mcpGrantProbeWaitMs } from '../platform/mcp-grant-lock';
import { sourceDisplayPath } from '../platform/source-locations';
import { profilePath, type configuration } from './configuration';
import { accountStatus } from './mcp-account';
import { mcpSources } from './mcp-sources';

type Loaded = ReturnType<typeof configuration>;
type Flow = Extract<McpLogin, { status: 'needs auth' }>;

async function list(loaded: Loaded): Promise<McpSettings> {
  const { allServers, servers, paths, diagnostics } = mcpSources(loaded);
  const selected = new Set(servers);
  const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`, undefined, mcpGrantProbeWaitMs);
  const display = (path: string, source: string) => sourceDisplayPath(loaded, path, source);
  return {
    servers: await Promise.all(
      allServers.map((source) =>
        accountStatus(source, runtime, {
          sourcePath: display(paths[source.source as keyof typeof paths]!, source.source),
          selected: selected.has(source),
        }),
      ),
    ),
    configFiles: Object.entries(paths).map(([source, path]) => display(path, source)),
    configError: diagnostics.length > 0,
    profileFile: display(profilePath(loaded.home, loaded.config.values.default_profile), 'profile'),
  };
}

interface Pending {
  owner: string;
  close(this: void): void;
  unwatch?: () => void;
  state?: string;
  finish?: Flow['acceptRedirect'];
}
type Reload = McpSettingsControl['reloadTools'];
interface ReloadRuntimes {
  id(): SessionId;
  use<R>(id: SessionId, operation: (runtime: { reloadMcpTools: Reload }) => R): R;
}
async function reloadTools(
  runtimes: ReloadRuntimes | undefined,
  name: string,
  signal: AbortSignal,
) {
  return runtimes?.use(runtimes.id(), (runtime) => runtime.reloadMcpTools(name, signal));
}

function configured(loaded: Loaded, name: string) {
  return mcpSources(loaded).allServers.find(
    ({ name: server, config }) => server === name && config.transport === 'http' && config.oauth,
  );
}

export function mcpSettings(
  current: () => Loaded,
  browserAuth: BrowserAuth | undefined,
  active: () => ReloadRuntimes | undefined,
) {
  const pending = new Map<string, Pending>();
  const begin: McpSettingsControl['begin'] = async (name, redirect, owner) => {
    const loaded = current();
    const source = configured(loaded, name);
    if (!source) return;
    pending.get(name)?.close();
    let locked = false;
    const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`, (_source, text) => {
      if (text === mcpGrantLockTimeoutMessage) locked = true;
    });
    const client = new McpClient(source, runtime);
    const entry: Pending = {
      owner: owner.id,
      close() {
        client.close();
        entry.unwatch?.();
        if (pending.get(name) === entry) pending.delete(name);
      },
    };
    pending.set(name, entry);
    if (owner.watch) entry.unwatch = owner.watch(entry.close);
    if (pending.get(name) !== entry) {
      entry.close();
      return 'failed';
    }
    const login = await client.login(AbortSignal.timeout(15000), redirect, mcpGrantProbeWaitMs);
    if (login.status !== 'needs auth' || pending.get(name) !== entry) {
      entry.close();
      return locked ? 'locked' : 'failed';
    }
    entry.state = new URL(login.authorizationUrl).searchParams.get('state')!;
    entry.finish = login.acceptRedirect;
    void login.completion.then(entry.close);
    return { authorizationUrl: login.authorizationUrl };
  };
  const control: McpSettingsControl = {
    list: () => list(current()),
    begin,
    reloadTools: (name, signal) => reloadTools(active(), name, signal),
    async finish(state, callback, owner) {
      const entry = [...pending.values()].find((flow) => flow.state === state);
      if (!entry?.finish || entry.owner !== owner) return false;
      const finish = entry.finish;
      delete entry.finish;
      return finish(callback);
    },
    async signOut(name) {
      const loaded = current();
      if (!configured(loaded, name)) return false;
      pending.get(name)?.close();
      try {
        await removeMcpGrant(`${loaded.home}/state`, name);
        return true;
      } catch (error) {
        if (error instanceof McpGrantLockTimeout) return 'locked';
        throw error;
      }
    },
  };
  return {
    route: (request: Request, identity: RequestIdentity, peer?: string) =>
      mcpSettingsRoute(request, {
        control,
        server: current().config.values.server,
        identity,
        browserAuth,
        peer,
      }),
    close() {
      for (const flow of pending.values()) flow.close();
    },
  };
}
