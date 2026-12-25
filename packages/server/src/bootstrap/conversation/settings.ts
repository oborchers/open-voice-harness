import type { runtimeLive } from '../replaceable-live';
import type { toolServices } from '../tools';
import type { AgentPorts, agentRuntime } from '../agents';
import { voiceToolCatalog } from '../voice';
import { mcpVoiceSettings } from '../mcp-voice-tools';
import { callCatalog } from '../call/catalog';

export function agentAdapters(
  services: ReturnType<typeof toolServices>,
  overrides?: AgentPorts,
): AgentPorts {
  return {
    registry: services.tools,
    sources: services.sources,
    mcp: services.mcp,
    mcpStatus: {
      open: (offset) => services.mcp.openTasks(offset),
      read: (id, offset) => services.mcp.read(id, offset),
    },
    mcpSearch: () =>
      (services.mcp.list() as { status: string }[]).some(({ status }) => status !== 'disabled') &&
      services.tools.definitions().some(({ name }) => name === 'mcp_discover'),
    ...overrides,
  };
}

export function agentSettings(
  provider: ReturnType<typeof runtimeLive>,
  services: ReturnType<typeof toolServices>,
  agents: ReturnType<typeof agentRuntime>['agents'],
) {
  return () => ({
    profile: provider.profile(),
    catalog: callCatalog(provider.resolved(), services),
    agents,
    preferredAgent: provider.preferredAgent,
  });
}

export function voiceMcpReload(
  provider: ReturnType<typeof runtimeLive>,
  services: ReturnType<typeof toolServices>,
  ready: () => boolean,
) {
  return mcpVoiceSettings(
    provider,
    services,
    ready,
    () => voiceToolCatalog(provider.profile(), callCatalog(provider.resolved(), services)).tools,
  );
}
