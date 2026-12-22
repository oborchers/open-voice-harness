import type { Store } from '@ovh/core';
import type { EffectGate } from '@ovh/core';
import type {
  Clock,
  ResolvedSources,
  RuntimeConfig,
  Scheduler,
  SessionId,
  ToolBoundary,
} from '@ovh/core/contracts';
import { McpTools, type Tools } from '@ovh/tools';
import { clock } from '../platform/runtime';
import { mcpRuntime } from '../platform/mcp-runtime';
import { scheduler } from '../platform/provider';
import type { builtinApproval } from './builtin-approval';
import type { McpConnections } from './mcp-connections';
import { RemoteMcpTasks } from './remote-mcp-tasks';
import type { workspaceSkills } from './skill-settings';

export interface RemoteTaskTiming {
  clock: Clock;
  scheduler: Scheduler;
}

export function mcpReload(
  mcp: McpTools,
  boundary: ToolBoundary,
  approval: ReturnType<typeof builtinApproval>,
  enabled: string[] | undefined,
) {
  return async (name: string, signal: AbortSignal) => {
    if (!mcp.taskClient(name)) return;
    const tool = 'mcp_discover';
    if (enabled && !enabled.includes(tool)) return { status: 'denied' as const };
    if (approval.required(tool)) return { status: 'denied' as const };
    const decision = await boundary.before(
      boundary.next(),
      tool,
      { server: name, cursor: null },
      { source: 'mcp:catalog' },
      signal,
    );
    if (!decision.allowed) return { status: 'denied' as const };
    signal.throwIfAborted();
    return mcp.reload(name, signal);
  };
}

export function installMcpTools(
  mcp: McpTools,
  tools: Tools,
  gate: () => EffectGate,
  {
    sources,
    loaded,
    connections,
  }: {
    sources: ResolvedSources;
    loaded: Parameters<typeof workspaceSkills>[0];
    connections: McpConnections | undefined;
  },
) {
  let installed = false;
  function install() {
    if (installed || !sources.mcpServers.length) return;
    mcp.install(
      tools,
      { invoke: (...args) => gate().invoke(...args) },
      {
        invoke: (name, input, _id, _background, signal) => gate().invokeModel(name, input, signal),
      },
    );
    installed = true;
  }
  if (!connections) {
    install();
    return;
  }
  const sync = () => {
    const { servers } = connections.sources(loaded);
    mcp.syncSources(servers, connections.enabled);
    for (const { name } of sources.mcpServers) delete sources.origins[`mcpServers.${name}`];
    sources.mcpServers.splice(
      0,
      sources.mcpServers.length,
      ...servers.filter(({ name }) => connections.enabled(name)),
    );
    for (const { name, source } of sources.mcpServers)
      sources.origins[`mcpServers.${name}`] = source;
    install();
  };
  sync();
  return connections.watch(sync);
}

export function diagnosedMcp(
  loaded: { cwd: string; home: string; config: { values: { profile: RuntimeConfig['profile'] } } },
  sources: ResolvedSources,
  store: Store,
  sessionId: SessionId,
  {
    remoteTaskTiming = { clock, scheduler },
    mcpConnections,
  }: {
    remoteTaskTiming?: RemoteTaskTiming;
    mcpConnections?: McpConnections;
  },
) {
  let closed = false;
  const remoteTasks = new RemoteMcpTasks({
    store,
    sessionId,
    ...remoteTaskTiming,
    client: (name) => mcp.taskClient(name, mcpConnections?.loaded(name)),
  });
  const mcp: McpTools = new McpTools(
    sources,
    {
      ...mcpRuntime(loaded.cwd, `${loaded.home}/state`, (source, text) => {
        if (!closed) store.diagnostic(sessionId, 'mcp.stderr', { source }, 'stderr', text);
      }),
      observe: (event) => {
        if (!closed) store.recordEvent(sessionId, 'mcp.observation', event);
      },
    },
    remoteTasks,
    loaded.config.values.profile.tools?.mcp_inline_bytes,
  );
  return {
    mcp,
    remoteTasks,
    closeMcp(this: void) {
      remoteTasks.close();
      mcp.close();
      closed = true;
    },
  };
}
