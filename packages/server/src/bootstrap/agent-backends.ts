import { approvalTarget } from '../platform/approval-target';
import { profileText } from '@ovh/core';
import { AcpPool, AcpAdmission, ExternalAgent, BuiltinAgent, admittedAgent } from '@ovh/agents';
import type {
  AgentBackend,
  McpCall,
  AgentEvent,
  AgentExecutionRoute,
  AgentId,
  AgentProcess,
  AgentProfile,
  AgentSubmission,
  AgentFolderResolver,
  AcpOutputWriter,
  TaskId,
} from '@ovh/core/contracts';
import { clock, identity, absolute } from '../platform/runtime';
import { scheduler } from '../platform/provider';
import { sourceServers } from '../platform/agent-sources';
import { agentWorkingFolders } from '../platform/agent-working-folder';
import type { AgentSources } from '../platform/agent-sources';
import type { BuiltinPorts } from './builtin';

export interface AgentBackendInstance {
  backend: AgentBackend;
  connect: () => Promise<void>;
  executionRoute?: AgentExecutionRoute;
  /** The backend enforces process capacity, queueing and startup deadlines itself. */
  managesLifecycle?: true;
  workingFolders?: AgentFolderResolver;
  receive?: (event: AgentEvent) => void;
}
interface AgentBackendContext {
  id: AgentId;
  name?: string;
  config: AgentProfile;
  cwd: string;
  trustedAgentFolders?: ReadonlySet<string> | undefined;
  sources?: AgentSources;
}
export type AgentBackendFactory = (context: AgentBackendContext) => AgentBackendInstance;

function builtinBackend(
  ports: BuiltinPorts | undefined,
  id: AgentId,
  config: AgentProfile,
): AgentBackendInstance {
  if (!ports || !config.model) throw new Error('Builtin requires model and effect gate');
  const model = config.model;
  const { modelForTask } = ports;
  const maxConcurrentTasks = config.limits?.maxConcurrentTasks ?? config.maxConcurrentTasks;
  const backend = new BuiltinAgent({
    ...ports,
    agentId: id,
    instructions: () =>
      config.prompt === undefined
        ? ports.instructions()
        : profileText([config.prompt, ports.instructions()].join('\n')),
    model: ports.model(model),
    ...(modelForTask ? { taskModel: (input: AgentSubmission) => modelForTask(model, input) } : {}),
    scheduler,
    limits: {
      ...config.limits,
      ...(maxConcurrentTasks === undefined ? {} : { maxConcurrentTasks }),
    },
  });
  return { backend, connect: () => Promise.resolve(), executionRoute: 'direct_model_api' };
}

export function agentBackends(ports: {
  processes: AgentProcess;
  admission?: AcpAdmission;
  ready?: (input: AgentSubmission) => boolean;
  processLimit?: number;
  captureAcp?: (taskId: TaskId) => AcpOutputWriter;
  approvalPrograms?: readonly string[];
  builtin?: BuiltinPorts;
  mcp?: McpCall;
  backends?: ReadonlyMap<string, AgentBackendFactory>;
}): ReadonlyMap<string, AgentBackendFactory> {
  const admission = ports.admission ?? new AcpAdmission(ports.processLimit ?? 4);
  const registry = new Map<string, AgentBackendFactory>([
    ['builtin', ({ id, config }) => builtinBackend(ports.builtin, id, config)],
    ['acp', (context) => acpBackend(context, ports, admission)],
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
          executionRoute: 'agent_managed',
          connect: () => backend.attach(id, config.sessionRef!),
          receive: (event) => backend.accept(event),
        };
      },
    ],
  ]);
  for (const [name, factory] of ports.backends ?? []) registry.set(name, factory);
  for (const [name, factory] of registry) {
    registry.set(name, (context) => {
      const instance = factory(context);
      if (instance.managesLifecycle) return instance;
      return {
        ...instance,
        backend: admittedAgent({
          backend: instance.backend,
          admission,
          owner: context.name ?? context.id,
          limit:
            context.config.maxConcurrentTasks ??
            instance.backend.capabilities.maxConcurrentTasks ??
            1,
          queueLimit: context.config.queueLimit ?? 0,
          ready: ports.ready ?? (() => true),
        }),
      };
    });
  }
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
    ...(config.startTimeoutMs === undefined ? {} : { startTimeoutMs: config.startTimeoutMs }),
    ...(config.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: config.requestTimeoutMs }),
    ...(config.operationTimeoutMs === undefined
      ? {}
      : { operationTimeoutMs: config.operationTimeoutMs }),
    idleTimeoutMs: config.idleTimeoutMs ?? 7_200_000,
  };
}

function acpBackend(
  { id, name, config, cwd, sources, trustedAgentFolders }: AgentBackendContext,
  ports: Parameters<typeof agentBackends>[0],
  admission: AcpAdmission,
): AgentBackendInstance {
  if (!config.command) throw new Error('ACP agent requires command');
  const configuredCwd = absolute(config.cwd ?? '.', cwd);
  const backend = new AcpPool({
    approvalTarget: (details, folder) => approvalTarget(details, folder, ports.approvalPrograms),
    admission,
    ...(name ? { admissionOwner: name } : {}),
    ...(ports.ready ? { ready: ports.ready } : {}),
    maxConcurrentTasks: config.maxConcurrentTasks ?? 2,
    ...(config.queueLimit === undefined ? {} : { queueLimit: config.queueLimit }),
    ...(ports.captureAcp ? { capture: ports.captureAcp } : {}),
    agentId: id,
    process: ports.processes,
    clock,
    ids: identity,
    scheduler,
  });
  return {
    backend,
    executionRoute: 'agent_managed',
    managesLifecycle: true,
    workingFolders: agentWorkingFolders(configuredCwd, cwd, trustedAgentFolders),
    connect: () =>
      backend.startAgent({
        agentId: id,
        cwd: configuredCwd,
        command: config.command!,
        args: config.args ?? [],
        launcher: config.harness ?? config.backend,
        ...(config.harness_model ? { harness_model: config.harness_model } : {}),
        ...(config.translate_sources ? { translate_sources: true } : {}),
        env_allow: config.env_allow ?? [],
        ...(config.env ? { env: config.env } : {}),
        ...(config.session_meta ? { session_meta: config.session_meta } : {}),
        ...(config.acpSession ? { acpSession: config.acpSession } : {}),
        ...selectedSources(config, sources),
        ...agentTimeouts(config),
      }),
  };
}
