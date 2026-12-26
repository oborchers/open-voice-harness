import { agentLaunchEnvironment } from '@ovh/live';
import { InputError } from '@ovh/core/contracts';
import {
  AgentTasks,
  requireEffectGuarantee,
  PendingInputs,
  StateAttention,
  Messages,
  askMessageForRequest,
  conversationUpdates,
  ProjectInbox,
  MessageDelivery,
  taskText,
  voiceApprovalMode,
  nextCallMessage,
  parseMessageData,
  noticeIsCurrent,
} from '@ovh/core';
import type { Store } from '@ovh/core';
import { registerAgentTools, discoveringMcp, matchChoice } from '@ovh/agents';
import type { DiscoverableMcp, AcpAdmission } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  JsonValue,
  ToolRegistration,
  AgentProcess,
  RuntimeConfig,
  PendingInput,
  SessionId,
  ResultImageKeeper,
} from '@ovh/core/contracts';
import { AgentProcesses } from '../platform/agent-process';
import { clock, identity } from '../platform/runtime';
import { agentBackends } from './agent-backends';
import { agentQuirk } from './coding-agents';
import type { AgentChoiceSource } from './agent-model-settings';
import type { AgentModelStore } from './agent-model-store';
import type { AgentKeys } from './agent-keys';
import { artifactPorts } from './artifacts';
import { capturingImages } from './agent-result-images';
import type { AgentBackendFactory, AgentBackendInstance } from './agent-backends';
import type { AgentSources } from '../platform/agent-sources';
import { scheduler } from '../platform/provider';

import type { BuiltinPorts } from './builtin';

export interface AgentPorts {
  admission?: AcpAdmission;
  ready?: (input: import('@ovh/core/contracts').AgentSubmission) => boolean;
  builtin?: BuiltinPorts;
  processes?: AgentProcess;
  registry?: ToolRegistration;
  mcp?: DiscoverableMcp;
  /** Open MCP tasks and saved MCP results for the status tool. */
  mcpStatus?: { open(offset: number): JsonValue; read(id: string, offset: number): JsonValue };
  backends?: ReadonlyMap<string, AgentBackendFactory>;
  sources?: AgentSources;
  savedModels?: AgentModelStore;
  keys?: AgentKeys;
}
interface AgentRuntimePorts {
  store: Store;
  sessionId: SessionId;
  config: RuntimeConfig;
  cwd: string;
  trustedAgentFolders?: ReadonlySet<string>;
  adapters: AgentPorts;
  preferredAgent?: (() => string | null) | undefined;
  attachments?: (
    ids: import('@ovh/core/contracts').AttachmentId[],
  ) => import('@ovh/core/contracts').AttachmentContent[];
  beforePermission?: (input: PendingInput) => Promise<{ allowed: boolean; reason: string }>;
  keepImage: ResultImageKeeper;
  messageRouting?: MessageRouting;
  storedFile?: Messages['ports']['storedFile'];
  /** The text read from the files of the conversation. */
  documents?: Pick<import('../platform/attachments').AttachmentFiles, 'text'>;
  betweenCallMessagesSpoken?: () => boolean;
  controlCall?: Parameters<typeof registerAgentTools>[0]['controlCall'];
}

export function agentRuntime(ports: AgentRuntimePorts) {
  const { store, sessionId } = ports;
  let closed = false;
  const attention = stateAttention(store, sessionId, ports.betweenCallMessagesSpoken);
  const inputs = runtimeInputs(ports, attention);
  const unsubscribeMode = store.approvals.subscribe(() => inputs.modeChanged());
  const messages = new Messages({
    ...ports.messageRouting,
    storedFile: ports.storedFile,
    betweenCallMessagesSpoken: ports.betweenCallMessagesSpoken,
    store,
    sessionId,
    clock,
    ids: identity,
    scheduler,
    inputs,
    attention,
  });
  const delivery = new MessageDelivery(messages);
  attention.bindDelivery(delivery);
  const agents = taskService(ports, inputs, attention);
  // A process knows its agent only by ID, and the keys are saved per name.
  const names = new Map<string, string>();
  const limits = { closed: () => closed, names };
  const processes = runtimeProcesses(ports, limits, ports.config.profile.agent_process_limit);
  // A look at the options never takes a place that a task needs.
  const probes = runtimeProcesses(ports, limits, 1);
  const choices = new Map<string, AgentChoiceSource>();
  const closeProcesses = () => {
    for (const owned of [processes, probes]) if (owned instanceof AgentProcesses) owned.close();
  };
  const externals = new Map<string, AgentBackendInstance>();
  try {
    registerBackends({ ports, agents, processes, probes, choices, externals, names });
    installAgentTools(ports, { agents, inputs, messages, delivery });
  } catch (error) {
    unsubscribeMode();
    agents.close();
    inputs.close();
    closeProcesses();
    throw error;
  }
  return {
    agents,
    choices,
    inputs,
    attention,
    messages,
    expireVoiceMessages: () => {
      delivery.endCall();
      messages.expireVoiceMessages();
    },
    event: (value: AgentEvent, sender: string) => {
      const config = ports.config.profile.agents ?? {};
      const entry = [...externals].find(
        ([name, backend]) =>
          backend.backend.listAgents().includes(value.agentId) &&
          (config[name]?.sender ?? name) === sender,
      );
      if (!entry) throw new InputError('Unknown agent sender');
      entry[1].receive!(value);
    },
    close: (deleted = false) => {
      closed = true;
      unsubscribeMode();
      delivery.close();
      messages.close(deleted);
      agents.close();
      inputs.close(deleted);
      closeProcesses();
    },
  };
}
export type MessageRouting = Pick<
  Messages['ports'],
  'owner' | 'route' | 'voiceTarget' | 'readVoiceStatus'
>;
function runtimeProcesses(
  ports: Parameters<typeof agentRuntime>[0],
  { closed, names }: { closed: () => boolean; names: ReadonlyMap<string, string> },
  limit = 4,
) {
  const { store, sessionId } = ports;
  return (
    ports.adapters.processes ??
    new AgentProcesses(
      (launch, env, inherited, sources) =>
        agentLaunchEnvironment(
          launch,
          env,
          inherited,
          sources,
          ports.trustedAgentFolders?.has(launch.cwd) ?? false,
        ),
      {
        limit,
        secrets: (launch) =>
          ports.adapters.keys?.resolve(names.get(launch.agentId)!, launch.env_secrets),
        onProcess: (pid, event, { stderr, ...exit }) => {
          if (closed()) return;
          if (event === 'started') store.recordEvent(sessionId, 'agent.process.started', { pid });
          else
            store.diagnostic(sessionId, 'agent.process.closed', { pid, ...exit }, 'stderr', stderr);
        },
      },
    )
  );
}

function runtimeInputs(
  ports: Parameters<typeof agentRuntime>[0],
  attention: StateAttention,
): PendingInputs {
  const { store, sessionId } = ports;
  const fallback = ports.config.profile.approvals?.mode ?? 'ask';
  return new PendingInputs({
    store,
    sessionId,
    clock,
    scheduler,
    attention,
    mode: () => store.approvals.get(ports.cwd, fallback),
    automaticText: ports.config.profile.strings['approval_auto_transcript'] ?? '',
    ...(ports.beforePermission ? { beforePermission: ports.beforePermission } : {}),
  });
}
function installAgentTools(
  ports: Parameters<typeof agentRuntime>[0],
  services: {
    agents: AgentTasks;
    inputs: PendingInputs;
    messages: Messages;
    delivery: MessageDelivery;
  },
): void {
  const { store, sessionId } = ports;
  const { agents, inputs, messages } = services;
  const fallback = ports.config.profile.approvals?.mode ?? 'ask';
  const inbox = new ProjectInbox(messages);
  if (ports.adapters.registry)
    registerAgentTools({
      registry: ports.adapters.registry,
      agents,
      ...(agents.hasWorkingFolders()
        ? { workingFolder: (name, selection) => agents.previewWorkingFolder(name, selection) }
        : {}),
      answer: (value) => inputs.answerVoice(value),
      pending: () => inputs.list(),
      prompt: taskText,
      approvalMode: (mode) =>
        voiceApprovalMode(
          {
            store,
            sessionId,
            inputs,
            ids: identity,
            clock,
            fallback,
            strings: ports.config.profile.strings,
          },
          mode,
        ),
      message: async (id, text, context) =>
        store.record(parseId('msg', id))?.sessionId === sessionId
          ? messages.answerHere(id, text)
          : inbox.answer({ id, text }, context),
      artifacts: artifactPorts(store, sessionId, ports.documents),
      ...(ports.controlCall ? { controlCall: ports.controlCall } : {}),
      backchannel: services.delivery,
      updates: conversationUpdates(messages, inputs),
      inbox,
      ...(ports.adapters.mcpStatus ? { mcp: ports.adapters.mcpStatus } : {}),
    });
}
function data(value: unknown): { [key: string]: unknown } {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: unknown })
    : {};
}

function registerBackends({
  ports,
  agents,
  processes,
  probes,
  choices,
  externals,
  names,
}: {
  names: Map<string, string>;
  ports: Parameters<typeof agentRuntime>[0];
  agents: AgentTasks;
  processes: AgentProcess;
  probes: AgentProcess;
  choices: Map<string, AgentChoiceSource>;
  externals: Map<string, AgentBackendInstance>;
}): void {
  const registry = agentBackends({
    ...(ports.adapters.builtin ? { builtin: ports.adapters.builtin } : {}),
    processes,
    probes,
    ...(ports.adapters.savedModels
      ? { saved: (name: string) => ports.adapters.savedModels!.choice(name) }
      : {}),
    ...admissionPorts(ports.adapters),
    processLimit: ports.config.profile.agent_process_limit ?? 4,
    captureAcp: (taskId) =>
      capturingImages(
        ports.store.acpOutput.writer(taskId, scheduler),
        ports.keepImage,
        (attachments) => agents.addResultAttachments(taskId, attachments),
      ),
    ...(ports.config.profile.approval_programs
      ? { approvalPrograms: ports.config.profile.approval_programs }
      : {}),
    ...(ports.adapters.mcp
      ? {
          mcp: discoveringMcp(ports.adapters.mcp),
        }
      : {}),
    ...(ports.adapters.backends ? { backends: ports.adapters.backends } : {}),
  });
  for (const [name, config] of Object.entries(ports.config.profile.agents ?? {})) {
    const id = parseId('agt', identity.next('agt'));
    names.set(id, name);
    const factory = registry.get(config.backend);
    if (!factory) throw new Error('Unknown agent backend');
    const instance = factory({
      id,
      name,
      config,
      cwd: ports.cwd,
      trustedAgentFolders: ports.trustedAgentFolders,
      ...(ports.adapters.sources ? { sources: ports.adapters.sources } : {}),
    });
    requireEffectGuarantee(
      instance.backend.capabilities.effectGuarantee,
      config.minimum_effect_guarantee ?? ports.config.profile.minimum_effect_guarantee,
    );
    if (instance.receive) externals.set(name, instance);
    agents.register(name, id, instance.backend, instance.connect, registration(instance, config));
    choices.set(name, choiceSource(instance, config));
  }
}

function choiceSource(
  { options }: AgentBackendInstance,
  config: import('@ovh/core/contracts').AgentProfile,
): AgentChoiceSource {
  const quirk = agentQuirk(config);
  if (options) return { kind: 'choice', options, ...(quirk ? { quirk } : {}) };
  const model = config.backend === 'builtin' ? config.model?.model : undefined;
  return model ? { kind: 'fixed', fixedModel: model } : { kind: 'none' };
}

function registration(
  instance: AgentBackendInstance,
  config: import('@ovh/core/contracts').AgentProfile,
): NonNullable<Parameters<AgentTasks['register']>[4]> {
  return {
    startTimeoutMs: instance.managesLifecycle ? 0 : (config.startTimeoutMs ?? 30_000),
    workingFolders: instance.workingFolders,
    check: instance.check,
    executionRoute: instance.executionRoute ?? 'unknown',
    model: config.model?.model ?? config.acpSession?.model ?? config.harness_model,
    runsChoice: fixedModel(config),
  };
}

/** The built-in agent runs the model of its profile: naming that same model is no other choice. */
function fixedModel(config: import('@ovh/core/contracts').AgentProfile) {
  const model = config.backend === 'builtin' ? config.model?.model : undefined;
  if (!model) return;
  return (choice: import('@ovh/core/contracts').AgentModelChoice) =>
    !choice.effort &&
    choice.model !== undefined &&
    'value' in matchChoice(choice.model, [{ value: model, name: model }]);
}

function stateAttention(store: Store, sessionId: SessionId, betweenCalls?: () => boolean) {
  return new StateAttention(() => {
    const records = store.attentionRecords(sessionId);
    if (betweenCalls?.() !== false)
      records.push(
        ...store.messages(sessionId, 'queued').filter((message) => {
          const details = parseMessageData(message.data);
          return (
            details.standalone &&
            nextCallMessage(store, sessionId, details) &&
            noticeIsCurrent(message, store.voice.now())
          );
        }),
      );
    return {
      count: new Set(records.map((record) => attentionIdentity(store, record))).size,
      summary: JSON.stringify({ records }),
    };
  });
}

function attentionIdentity(store: Store, record: import('@ovh/core/contracts').Record): string {
  const value = data(record.data);
  const source = value['originId'] ?? askMessageForRequest(store, record);
  return typeof source === 'string' ? source : record.id;
}

function taskService(
  ports: Parameters<typeof agentRuntime>[0],
  inputs: PendingInputs,
  attention: StateAttention,
) {
  return new AgentTasks({
    store: ports.store,
    sessionId: ports.sessionId,
    clock,
    ids: identity,
    inputs,
    attention,
    principal: (name) => ports.config.profile.agents?.[name]?.sender ?? name,
    preferredAgent: ports.preferredAgent,
    scheduler,
    startFailure: ports.config.profile.strings['agent_start_failed'] ?? '',
    cancellation: {
      question: ports.config.profile.strings['agent_cancel_question'] ?? '',
      confirm: ports.config.profile.strings['agent_cancel_confirm'] ?? '',
      decline: ports.config.profile.strings['agent_cancel_decline'] ?? '',
      timeoutMs: (name) => ports.config.profile.agents?.[name]?.requestTimeoutMs,
    },
    silenceNotice: ports.config.profile.strings['agent_silent'] ?? '',
    ...(ports.attachments ? { attachments: ports.attachments } : {}),
    queuedNotice: ports.config.profile.strings['agent_queued'] ?? '',
  });
}

function admissionPorts(adapters: AgentPorts) {
  return {
    ...(adapters.admission ? { admission: adapters.admission } : {}),
    ...(adapters.ready ? { ready: adapters.ready } : {}),
  };
}
