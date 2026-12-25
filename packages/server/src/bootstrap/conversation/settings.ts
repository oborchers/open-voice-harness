import type { runtimeLive } from '../replaceable-live';
import type { toolServices } from '../tools';
import type { AgentPorts, agentRuntime } from '../agents';
import { voiceToolCatalog } from '../voice';
import { mcpVoiceSettings } from '../mcp-voice-tools';
import { callCatalog } from '../call/catalog';
import { instructionCore, planLiveInstructions } from '../live-instructions';
import { LiveInstructionsTooLong } from '../../ingress/relay-output';
import type { LiveTool } from '@ovh/core/contracts';

export function agentAdapters(
  services: ReturnType<typeof toolServices>,
  callTools: () => { name: string }[] | undefined,
  overrides?: AgentPorts,
): AgentPorts {
  // A call keeps the tools that it started with, so the registry can hold more than the model has.
  const offered = (spoken: boolean) =>
    (spoken ? callTools() : undefined) ?? services.tools.definitions();
  return {
    registry: services.tools,
    sources: services.sources,
    mcp: services.mcp,
    mcpStatus: {
      open: (offset) => services.mcp.openTasks(offset),
      read: (id, offset) => services.mcp.read(id, offset),
    },
    mcpSearch: (spoken) =>
      (services.mcp.list() as { status: string }[]).some(({ status }) => status !== 'disabled') &&
      ['mcp_list', 'mcp_discover'].every((tool) =>
        offered(spoken).some(({ name }) => name === tool),
      ),
    ...overrides,
  };
}

export function agentSettings(
  provider: ReturnType<typeof runtimeLive>,
  services: ReturnType<typeof toolServices>,
  { agents, choices }: Pick<ReturnType<typeof agentRuntime>, 'agents' | 'choices'>,
) {
  return () => ({
    choices,
    profile: provider.profile(),
    catalog: callCatalog(provider.resolved(), services),
    agents,
    preferredAgent: provider.preferredAgent,
  });
}

export function voiceMcpReload(
  provider: ReturnType<typeof runtimeLive>,
  services: ReturnType<typeof toolServices>,
  loaded: Parameters<typeof instructionCore>[0],
  ready: () => boolean,
) {
  const catalog = () =>
    voiceToolCatalog(provider.profile(), callCatalog(provider.resolved(), services));
  const fits = (tools: LiveTool[]) => {
    // What the connection started without stays out until the next one.
    if (services.voiceTools.room.exceeded) return false;
    try {
      planLiveInstructions(
        instructionCore(loaded),
        services.voiceTools.instructions(),
        provider.resolved(),
        { tools, hostedTools: catalog().hostedTools },
      );
      return true;
    } catch (error) {
      if (error instanceof LiveInstructionsTooLong) return false;
      throw error;
    }
  };
  const { named } = services.voiceTools;
  const voice = mcpVoiceSettings(provider, services, ready, () => catalog().tools, { fits, named });
  services.mcpCatalogs.onChanged(() => void voice.sync());
  // A catalog that arrived while the connection was opening or renewing is sent now.
  provider.adapter.subscribe((event) => {
    if (
      event.type === 'ready' ||
      (event.type === 'transportRenewed' && event.phase === 'completed')
    )
      void voice.sync();
  });
  services.mcpCatalogs.loadMissing();
  return voice;
}
