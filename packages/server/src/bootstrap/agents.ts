import { AgentTasks, PendingInputs, StateAttention, profileText, boundedText } from '@ovh/core';
import type { Store } from '@ovh/core';
import { registerAgentTools, discoveringMcp } from '@ovh/agents';
import type { DiscoverableMcp } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  ToolRegistration,
  AgentProcess,
  JsonValue,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import { AgentProcesses } from '../platform/agent-process';
import { clock, identity } from '../platform/runtime';
import { agentBackends } from './agent-backends';
import type { AgentBackendFactory, AgentBackendInstance } from './agent-backends';
import type { AgentSources } from '../platform/agent-sources';
import { scheduler } from '../platform/provider';

export interface AgentPorts {
  processes?: AgentProcess;
  registry?: ToolRegistration;
  mcp?: DiscoverableMcp;
  backends?: ReadonlyMap<string, AgentBackendFactory>;
  sources?: AgentSources;
}
export function agentRuntime(ports: {
  store: Store;
  sessionId: SessionId;
  config: RuntimeConfig;
  cwd: string;
  adapters: AgentPorts;
}) {
  const { store, sessionId } = ports;
  let closed = false;
  const presentation = {
    maxChars: ports.config.profile.agent_presentation?.max_chars ?? 1000,
    truncated: ports.config.profile.strings['agent_truncated'] ?? '',
  };
  const attention = new StateAttention(() => {
    const records = store
      .records(sessionId)
      .filter((record) =>
        record.id.startsWith('req_')
          ? record.state === 'open' || data(record.data)['forward_failed'] === true
          : record.id.startsWith('task_') && data(record.data)['noticePending'] === true,
      );
    return {
      count: records.length,
      summary: boundedText(JSON.stringify(records), presentation).text,
    };
  });
  const inputs = new PendingInputs({ store, sessionId, clock, scheduler, attention, presentation });
  const agents = new AgentTasks({ store, sessionId, clock, ids: identity, inputs, attention });
  const processes =
    ports.adapters.processes ??
    new AgentProcesses({
      onProcess: (pid, event) => {
        if (!closed) store.recordEvent(sessionId, `agent.process.${event}`, { pid });
      },
    });
  const externals = new Map<string, AgentBackendInstance>();
  try {
    registerBackends({ ports, agents, processes, externals });
    if (ports.adapters.registry)
      registerAgentTools({
        registry: ports.adapters.registry,
        agents,
        answer: (value) => inputs.answer(value),
        prompt: profileText,
      });
  } catch (error) {
    agents.close();
    inputs.close();
    if (processes instanceof AgentProcesses) processes.close();
    throw error;
  }
  return {
    agents,
    inputs,
    attention,
    event: (value: AgentEvent, sender: string) => {
      const config = ports.config.profile.agents ?? {};
      const entry = [...externals].find(
        ([name, backend]) =>
          backend.backend.listAgents().includes(value.agentId) &&
          (config[name]?.sender ?? name) === sender,
      );
      if (!entry) throw new Error('Unknown agent sender');
      entry[1].receive!(value);
    },
    close: () => {
      closed = true;
      agents.close();
      inputs.close();
      if (processes instanceof AgentProcesses) processes.close();
    },
  };
}
function data(value: JsonValue): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function registerBackends({
  ports,
  agents,
  processes,
  externals,
}: {
  ports: Parameters<typeof agentRuntime>[0];
  agents: AgentTasks;
  processes: AgentProcess;
  externals: Map<string, AgentBackendInstance>;
}): void {
  const registry = agentBackends({
    processes,
    ...(ports.adapters.mcp
      ? {
          mcp: discoveringMcp(
            ports.adapters.mcp,
            ports.adapters.sources?.mcpServers.map((server) => server.name) ?? [],
          ),
        }
      : {}),
    ...(ports.adapters.backends ? { backends: ports.adapters.backends } : {}),
  });
  for (const [name, config] of Object.entries(ports.config.profile.agents ?? {})) {
    const id = parseId('agt', identity.next('agt'));
    const factory = registry.get(config.backend);
    if (!factory) throw new Error('Unknown agent backend');
    const instance = factory({
      id,
      config,
      cwd: ports.cwd,
      ...(ports.adapters.sources ? { sources: ports.adapters.sources } : {}),
    });
    if (instance.receive) externals.set(name, instance);
    agents.register(name, id, instance.backend, instance.connect);
  }
}
