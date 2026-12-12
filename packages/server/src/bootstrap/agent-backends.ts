import { approvalTarget } from '../platform/approval-target';
import { profileText } from '@ovh/core';
import { AcpPool, AcpAdmission, ExternalAgent, BuiltinAgent } from '@ovh/agents';
import type {
  AgentBackend,
  McpCall,
  AgentEvent,
  AgentId,
  AgentProcess,
  AgentProfile,
} from '@ovh/core/contracts';
import { clock, identity, absolute } from '../platform/runtime';
import { scheduler } from '../platform/provider';
import { sourceServers } from '../platform/agent-sources';
import type { AgentSources } from '../platform/agent-sources';
import type { BuiltinPorts } from './builtin';

export interface AgentBackendInstance {
  backend: AgentBackend;
  connect: () => Promise<void>;
  receive?: (event: AgentEvent) => void;
}
interface AgentBackendContext {
  id: AgentId;
  config: AgentProfile;
  cwd: string;
  sources?: AgentSources;
}
export type AgentBackendFactory = (context: AgentBackendContext) => AgentBackendInstance;

function builtinBackend(ports: BuiltinPorts | undefined, id: AgentId, config: AgentProfile) {
  if (!ports || !config.model) throw new Error('Builtin requires model and effect gate');
  const backend = new BuiltinAgent({
    ...ports,
    agentId: id,
    instructions:
      config.prompt === undefined
        ? ports.instructions
        : profileText([config.prompt, ports.instructions].join('\n')),
    model: ports.model(config.model),
    scheduler,
    ...(config.limits ? { limits: config.limits } : {}),
  });
  return { backend, connect: () => Promise.resolve() };
}

export function agentBackends(ports: {
  processes: AgentProcess;
  processLimit?: number;
  approvalPrograms?: readonly string[];
  builtin?: BuiltinPorts;
  mcp?: McpCall;
  backends?: ReadonlyMap<string, AgentBackendFactory>;
}): ReadonlyMap<string, AgentBackendFactory> {
  const admission = new AcpAdmission(ports.processLimit ?? 4);
  const registry = new Map<string, AgentBackendFactory>([
    ['builtin', ({ id, config }) => builtinBackend(ports.builtin, id, config)],
    [
      'acp',

      ({ id, config, cwd, sources }) => {
        if (!config.command) throw new Error('ACP agent requires command');
        const backend = new AcpPool({
          approvalTarget: (details, folder) =>
            approvalTarget(details, folder, ports.approvalPrograms),
          admission,
          maxConcurrentTasks: config.maxConcurrentTasks ?? 2,
          queueLimit: config.queueLimit ?? 20,
          agentId: id,
          process: ports.processes,
          clock,
          ids: identity,
          scheduler,
        });
        return {
          backend,
          connect: () =>
            backend.startAgent({
              agentId: id,
              cwd: absolute(config.cwd ?? '.', cwd),
              command: config.command!,
              args: config.args ?? [],
              launcher: config.harness ?? config.backend,
              ...(config.harness_model ? { harness_model: config.harness_model } : {}),
              ...(config.translate_sources ? { translate_sources: true } : {}),
              env_allow: config.env_allow ?? [],
              ...(config.env ? { env: config.env } : {}),
              ...(config.session_meta ? { session_meta: config.session_meta } : {}),
              ...selectedSources(config, sources),
              ...agentTimeouts(config),
            }),
        };
      },
    ],
    [
      'external-mcp',
      ({ id, config }) => {
        if (!ports.mcp || !config.sessionRef)
          throw new Error('External agent requires MCP and sessionRef');
        const backend = new ExternalAgent({
          agentId: id,
          call: ports.mcp,
          operations: config.operations ?? {},
          scheduler,
          timeoutMs: config.operationTimeoutMs ?? 0,
        });
        return {
          backend,
          connect: () => backend.attach(id, config.sessionRef!),
          receive: (event) => backend.accept(event),
        };
      },
    ],
  ]);
  registry.set('codex-acp', registry.get('acp')!);
  for (const [name, factory] of ports.backends ?? []) registry.set(name, factory);
  return registry;
}

function selectedSources(config: AgentProfile, sources: AgentSources | undefined) {
  return {
    rules: config.translate_sources
      ? (config.rules ?? sources?.instructions.map((rule) => rule.path) ?? [])
      : [],
    ...(config.translate_sources && config.rules === undefined && sources
      ? { ruleText: sources.instructions.map((rule) => rule.text).join('\n\n') }
      : {}),
    skills: config.translate_sources
      ? (config.skills ?? sources?.skills.map((skill) => skill.path) ?? [])
      : [],
    mcpServers: config.mcpServers ?? sourceServers(sources?.mcpServers ?? []),
  };
}

function agentTimeouts(config: AgentProfile) {
  return {
    startTimeoutMs: config.startTimeoutMs ?? 30_000,
    ...(config.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: config.requestTimeoutMs }),
    ...(config.operationTimeoutMs === undefined
      ? {}
      : { operationTimeoutMs: config.operationTimeoutMs }),
    idleTimeoutMs: config.idleTimeoutMs ?? 7_200_000,
  };
}
