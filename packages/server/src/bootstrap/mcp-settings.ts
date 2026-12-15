import type { McpReloadedTool, McpSettings, SessionId } from '@ovh/core/contracts';
import { mcpSettingsRoute, type McpSettingsControl } from '../ingress/mcp-settings';
import type { BrowserAuth } from '../ingress/browser-auth';
import type { RequestIdentity } from '../ingress/credentials';
import { mcpRuntime } from '../platform/mcp-runtime';
import { mcpGrantProbeWaitMs } from '../platform/mcp-grant-lock';
import type { configuration } from './configuration';
import { probeMcp } from './mcp-account';
import { browserMcpLogin } from './mcp-browser-login';
import { mcpConnectionRevision, sameMcpSource, type McpConnections } from './mcp-connections';
import { listMcpSettings, mcpTarget } from './mcp-settings-list';

type Loaded = ReturnType<typeof configuration>;

type Reload = McpSettingsControl['reloadTools'];
interface McpRuntimeSettings {
  reloadMcpTools: Reload;
  mcpStatus(
    name: string,
    enabled: boolean,
  ): { status: string | undefined; tools: McpReloadedTool[] | undefined };
  withdrawMcpTools(name: string): ReturnType<Reload>;
}
interface ReloadRuntimes {
  id(): SessionId;
  use<R>(id: SessionId, operation: (runtime: McpRuntimeSettings) => R): R;
}

export function mcpSettings(
  current: () => Loaded,
  browserAuth: BrowserAuth | undefined,
  active: () => ReloadRuntimes | undefined,
  connections: McpConnections,
) {
  const login = browserMcpLogin(current, connections.loaded);
  const runtimeUse = <R>(operation: (runtime: McpRuntimeSettings) => R) => {
    const runtimes = active();
    return runtimes?.use(runtimes.id(), operation);
  };
  const control: McpSettingsControl = {
    list: (canManage): Promise<McpSettings> =>
      listMcpSettings(current(), connections, {
        canManage,
        view: (name, enabled) => runtimeUse((runtime) => runtime.mcpStatus(name, enabled)),
      }),
    save: (input) => ({ saved: true, restartRequired: connections.save(current(), input) }),
    async setEnabled(input) {
      const loaded = current();
      if (!connections.setEnabled(loaded, input)) return;
      const name = input.server;
      const tools = input.enabled
        ? undefined
        : await runtimeUse((runtime) => runtime.withdrawMcpTools(name));
      const saved = connections.saved(loaded).entries.get(name);
      return {
        saved: true,
        restartRequired: !sameMcpSource(connections.loaded(name), saved),
        ...(tools && { tools }),
      };
    },
    async checkSaved({ server, revision }, signal) {
      const loaded = current();
      const source = connections.saved(loaded).entries.get(server);
      const target = mcpTarget(source);
      if (
        !source ||
        source.config.transport !== 'http' ||
        !target ||
        mcpConnectionRevision(source) !== revision
      )
        return 'changed';
      const runtime = mcpRuntime(
        loaded.cwd,
        `${loaded.home}/state`,
        undefined,
        mcpGrantProbeWaitMs,
      );
      const { status } = await probeMcp(
        source,
        runtime,
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      );
      return { status, target };
    },
    ...login.control,
    reloadTools: async (name, signal) =>
      connections.enabled(name)
        ? runtimeUse((runtime) => runtime.reloadMcpTools(name, signal))
        : undefined,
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
    close: login.close,
  };
}
