import type {
  McpReloadedTool,
  McpSource,
  McpToolPermissions,
  SessionId,
} from '@ovh/core/contracts';
import { mcpSettingsRoute, type McpSettingsControl } from '../ingress/mcp-settings';
import type { BrowserAuth } from '../ingress/browser-auth';
import type { RequestIdentity } from '../ingress/credentials';
import { mcpRuntime } from '../platform/mcp-runtime';
import { mcpGrantProbeWaitMs } from '../platform/mcp-grant-lock';
import type { configuration } from './configuration';
import { probeMcp, type ProbeSink } from './mcp-account';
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
  recordMcpProbe: ProbeSink;
}
interface ReloadRuntimes {
  id(): SessionId;
  use<R>(id: SessionId, operation: (runtime: McpRuntimeSettings) => R): R;
}

// One check writes to one conversation, even if the selection changes meanwhile.
// Without an active conversation, or after it is gone, the evidence is dropped.
function probeSink(active: () => ReloadRuntimes | undefined): ProbeSink {
  const runtimes = active();
  const id = runtimes?.id();
  return (event) => {
    try {
      // use() would build a runtime again for a conversation that is no longer selected.
      if (runtimes && id && runtimes.id() === id)
        runtimes.use(id, (runtime) => runtime.recordMcpProbe(event));
    } catch {
      // The conversation was removed while the check ran.
    }
  };
}

async function checkSavedConnection(
  loaded: Loaded,
  source: McpSource | undefined,
  revision: string,
  signal: AbortSignal,
  record?: ProbeSink,
) {
  const target = mcpTarget(source);
  if (
    !source ||
    source.config.transport !== 'http' ||
    !target ||
    mcpConnectionRevision(source) !== revision
  )
    return 'changed' as const;
  const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`, undefined, mcpGrantProbeWaitMs);
  const { status } = await probeMcp(
    source,
    runtime,
    AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    record,
  );
  return { status, target };
}

export function mcpSettings(
  current: () => Loaded,
  browserAuth: BrowserAuth | undefined,
  active: () => ReloadRuntimes | undefined,
  connections: McpConnections,
  permissions: (canManage: boolean) => McpToolPermissions,
) {
  const login = browserMcpLogin(current, connections.loaded);
  const runtimeUse = <R>(operation: (runtime: McpRuntimeSettings) => R) => {
    const runtimes = active();
    return runtimes?.use(runtimes.id(), operation);
  };
  const savedChange = async (loaded: Loaded, name: string, withdraw: boolean) => {
    const tools = withdraw
      ? await runtimeUse((runtime) => runtime.withdrawMcpTools(name))
      : undefined;
    const saved = connections.saved(loaded).entries.get(name);
    return {
      saved: true as const,
      restartRequired: !sameMcpSource(connections.loaded(name), saved),
      ...(tools && { tools }),
    };
  };
  const control: McpSettingsControl = {
    async list(canManage) {
      return {
        permissions: permissions(canManage),
        ...(await listMcpSettings(current(), connections, {
          canManage,
          view: (name, enabled) => runtimeUse((runtime) => runtime.mcpStatus(name, enabled)),
          record: probeSink(active),
        })),
      };
    },
    save: (input) => ({ saved: true, restartRequired: connections.save(current(), input) }),
    async setEnabled(input) {
      const loaded = current();
      if (!connections.setEnabled(loaded, input)) return;
      return savedChange(loaded, input.server, !input.enabled);
    },
    async setSelected(input) {
      const loaded = current();
      const result = connections.setSelected(loaded, input);
      if (result === 'changed') return result;
      if (result !== 'saved') return;
      return savedChange(loaded, input.server, !input.selected);
    },
    checkSaved({ server, revision }, signal) {
      const loaded = current();
      const source = connections.saved(loaded).entries.get(server);
      return checkSavedConnection(loaded, source, revision, signal, probeSink(active));
    },
    ...login.control,
    async reloadTools(name, signal) {
      const running = connections.loaded(name);
      if (running && connections.enabled(name) && connections.selected(current(), running))
        return runtimeUse((runtime) => runtime.reloadMcpTools(name, signal));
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
    close: login.close,
  };
}
