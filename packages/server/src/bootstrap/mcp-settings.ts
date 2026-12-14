import { McpClient, type McpLogin } from '@ovh/tools';
import type { McpSettings } from '@ovh/core/contracts';
import {
  mcpSettingsRoute,
  type McpSettingsControl,
  type McpBrowserOwner,
} from '../ingress/mcp-settings';
import type { BrowserAuth } from '../ingress/browser-auth';
import type { RequestIdentity } from '../ingress/credentials';
import { removeMcpGrant, mcpRuntime } from '../platform/mcp-runtime';
import { sourceDisplayPath } from '../platform/source-locations';
import { profilePath, type configuration } from './configuration';
import { accountStatus } from './mcp-account';
import { mcpSources } from './mcp-sources';

type Loaded = ReturnType<typeof configuration>;
type Flow = Extract<McpLogin, { status: 'needs auth' }>;

async function list(loaded: Loaded): Promise<McpSettings> {
  const { allServers, servers, paths, diagnostics } = mcpSources(loaded);
  const selected = new Set(servers);
  const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`);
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

export function mcpSettings(current: () => Loaded, browserAuth: BrowserAuth | undefined) {
  const pending = new Map<string, Pending>();
  const configured = (loaded: Loaded, name: string) =>
    mcpSources(loaded).allServers.find(
      ({ name: server, config }) => server === name && config.transport === 'http' && config.oauth,
    );
  async function begin(name: string, redirect: string, owner: McpBrowserOwner) {
    const loaded = current();
    const source = configured(loaded, name);
    if (!source) return;
    pending.get(name)?.close();
    const client = new McpClient(source, mcpRuntime(loaded.cwd, `${loaded.home}/state`));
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
      return 'failed' as const;
    }
    const login = await client.login(AbortSignal.timeout(15000), redirect);
    if (login.status !== 'needs auth' || pending.get(name) !== entry) {
      entry.close();
      return 'failed' as const;
    }
    entry.state = new URL(login.authorizationUrl).searchParams.get('state')!;
    entry.finish = login.acceptRedirect;
    void login.completion.then(entry.close);
    return { authorizationUrl: login.authorizationUrl };
  }
  const control: McpSettingsControl = {
    list: () => list(current()),
    begin,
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
      await removeMcpGrant(`${loaded.home}/state`, name);
      return true;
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
