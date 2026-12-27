import { approvalTarget } from '../platform/approval-target';
import { profileText } from '@ovh/core';
import {
  AcpAgent,
  AcpPool,
  AcpAdmission,
  ExternalAgent,
  PullAgent,
  BuiltinAgent,
  admittedAgent,
  readAcpOptions,
  type AcpOptions,
} from '@ovh/agents';
import type {
  AgentBackend,
  McpCall,
  AgentEvent,
  AgentExecutionRoute,
  AgentId,
  AgentProcess,
  AgentLaunch,
  AgentModelChoice,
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
  /** Optional non-submitting probe. Its result describes exactly what was observed. */
  check?: () => Promise<string>;
  executionRoute?: AgentExecutionRoute;
  /** The backend enforces process capacity, queueing and startup deadlines itself. */
  managesLifecycle?: true;
  /** Reads what the agent offers from a session of its own, without a prompt. */
  options?: (model: string | undefined, abandoned: AbortSignal) => Promise<AcpOptions>;
  workingFolders?: AgentFolderResolver;
  receive?: (event: AgentEvent) => void;
  /** Its tasks wait until a session takes them. */
  mailbox?: { sender: string; waitMs: number; silenceMs: number };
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
    ran: { model: model.model, effort: 'not reported' },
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

function pullBackend({ id, name, config }: AgentBackendContext): AgentBackendInstance {
  return {
    backend: new PullAgent(id),
    connect: () => Promise.resolve(),
    executionRoute: 'agent_managed',
    // Nothing runs here, so a waiting task takes no process place.
    managesLifecycle: true,
    mailbox: {
      sender: config.sender ?? name ?? id,
      waitMs: config.waitTimeoutMs ?? 86_400_000,
      silenceMs: config.idleTimeoutMs ?? 7_200_000,
    },
  };
}

export function agentBackends(ports: {
  processes: AgentProcess;
  admission?: AcpAdmission;
  ready?: (input: AgentSubmission) => boolean;
  processLimit?: number;
  captureAcp?: (taskId: TaskId) => AcpOutputWriter;
  approvalPrograms?: readonly string[];
  builtin?: BuiltinPorts;
  /** Starts the processes that only read options, apart from those of running tasks. */
  probes?: AgentProcess;
  saved?: (name: string) => AgentModelChoice | undefined;
  mcp?: McpCall;
  backends?: ReadonlyMap<string, AgentBackendFactory>;
}): ReadonlyMap<string, AgentBackendFactory> {
  const admission = ports.admission ?? new AcpAdmission(ports.processLimit ?? 4);
  const registry = new Map<string, AgentBackendFactory>([
    ['builtin', ({ id, config }) => builtinBackend(ports.builtin, id, config)],
    ['acp', (context) => acpBackend(context, ports, admission)],
    ['pull', pullBackend],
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
  const launch = acpLaunch(id, config, configuredCwd, sources);
  const transport = { agentId: id, process: ports.processes, clock, ids: identity, scheduler };
  const backend = new AcpPool({
    ...transport,
    approvalTarget: (details, folder) => approvalTarget(details, folder, ports.approvalPrograms),
    admission,
    ...(name ? { admissionOwner: name } : {}),
    ...(ports.ready ? { ready: ports.ready } : {}),
    ...(name && ports.saved ? { saved: () => ports.saved!(name) } : {}),
    maxConcurrentTasks: config.maxConcurrentTasks ?? 2,
    ...(config.queueLimit === undefined ? {} : { queueLimit: config.queueLimit }),
    ...(ports.captureAcp ? { capture: ports.captureAcp } : {}),
  });
  return {
    backend,
    executionRoute: 'agent_managed',
    managesLifecycle: true,
    workingFolders: agentWorkingFolders(configuredCwd, cwd, trustedAgentFolders),
    connect: () => backend.startAgent(launch),
    options: (model, abandoned) =>
      readAcpOptions(
        { process: ports.probes ?? ports.processes, scheduler },
        launch,
        model,
        abandoned,
      ),
    check: async () => {
      const peer = new AcpAgent(transport);
      const timeout = launch.startTimeoutMs || 10_000;
      await peer.check({ ...launch, startTimeoutMs: Math.min(timeout, 10_000) });
      return 'The adapter answered the Agent Client Protocol handshake. No session was opened. Model sign-in is still unverified.';
    },
  };
}

function acpLaunch(
  id: AgentId,
  config: AgentProfile,
  configuredCwd: string,
  sources: AgentSources | undefined,
): AgentLaunch {
  return {
    agentId: id,
    cwd: configuredCwd,
    command: config.command!,
    args: config.args ?? [],
    launcher: config.harness ?? config.backend,
    ...(config.harness_model ? { harness_model: config.harness_model } : {}),
    ...(config.translate_sources ? { translate_sources: true } : {}),
    env_allow: config.env_allow ?? [],
    ...(config.env ? { env: config.env } : {}),
    ...(config.env_secrets ? { env_secrets: config.env_secrets } : {}),
    ...(config.session_meta ? { session_meta: config.session_meta } : {}),
    ...(config.acpSession ? { acpSession: config.acpSession } : {}),
    ...selectedSources(config, sources),
    ...agentTimeouts(config),
  };
}
