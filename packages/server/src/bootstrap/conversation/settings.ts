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
  const { named, withoutSpareCall: spare } = services.voiceTools;
  const rules = { fits, named, spare };
  const voice = mcpVoiceSettings(provider, services, ready, () => catalog().tools, rules);
  services.mcpCatalogs.onChanged(() => void voice.sync());
  services.mcp.onFound(voice.offerFound);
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
