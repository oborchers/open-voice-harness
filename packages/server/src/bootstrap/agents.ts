import { InputError } from '@ovh/core/contracts';
import {
  AgentTasks,
  requireEffectGuarantee,
  PendingInputs,
  StateAttention,
  Messages,
  askMessageForRequest,
  MessageDelivery,
  taskText,
  compactState,
  voiceApprovalMode,
} from '@ovh/core';
import type { Store } from '@ovh/core';
import { registerAgentTools, discoveringMcp } from '@ovh/agents';
import type { DiscoverableMcp, AcpAdmission } from '@ovh/agents';
import { parseId } from '@ovh/core/contracts';
import type {
  AgentEvent,
  ToolRegistration,
  AgentProcess,
  RuntimeConfig,
  PendingInput,
  SessionId,
} from '@ovh/core/contracts';
import { AgentProcesses } from '../platform/agent-process';
import { clock, identity } from '../platform/runtime';
import { agentBackends } from './agent-backends';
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
  backends?: ReadonlyMap<string, AgentBackendFactory>;
  sources?: AgentSources;
}
export function agentRuntime(ports: {
  store: Store;
  sessionId: SessionId;
  config: RuntimeConfig;
  cwd: string;
  adapters: AgentPorts;
  attachments?: (
    ids: import('@ovh/core/contracts').AttachmentId[],
  ) => import('@ovh/core/contracts').AttachmentContent[];
  beforePermission?: (input: PendingInput) => Promise<{ allowed: boolean; reason: string }>;
  messageRouting?: Pick<import('@ovh/core').Messages['ports'], 'owner' | 'route'>;
}) {
  const { store, sessionId } = ports;
  let closed = false;
  const presentation = {
    maxChars: ports.config.profile.agent_presentation?.max_chars ?? 1000,
    truncated: ports.config.profile.strings['agent_truncated'] ?? '',
  };
  const attention = stateAttention(store, sessionId, presentation);
  const inputs = runtimeInputs(ports, attention, presentation);
  const unsubscribeMode = store.approvals.subscribe(() => inputs.modeChanged());
  const messages = new Messages({
    ...ports.messageRouting,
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
  const processes =
    ports.adapters.processes ??
    new AgentProcesses({
      limit: ports.config.profile.agent_process_limit ?? 4,
      onProcess: (pid, event) => {
        if (!closed) store.recordEvent(sessionId, `agent.process.${event}`, { pid });
      },
    });
  const externals = new Map<string, AgentBackendInstance>();
  try {
    registerBackends({ ports, agents, processes, externals });
    installAgentTools(ports, { agents, inputs, messages });
  } catch (error) {
    unsubscribeMode();
    agents.close();
    inputs.close();
    if (processes instanceof AgentProcesses) processes.close();
    throw error;
  }
  return {
    agents,
    inputs,
    attention,
    messages,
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
      if (processes instanceof AgentProcesses) processes.close();
    },
  };
}
function runtimeInputs(
  ports: Parameters<typeof agentRuntime>[0],
  attention: StateAttention,
  presentation: { maxChars: number; truncated: string },
): PendingInputs {
  const { store, sessionId } = ports;
  const fallback = ports.config.profile.approvals?.mode ?? 'ask';
  return new PendingInputs({
    store,
    sessionId,
    clock,
    scheduler,
    attention,
    presentation,
    mode: () => store.approvals.get(ports.cwd, fallback),
    automaticText: ports.config.profile.strings['approval_auto_transcript'] ?? '',
    ...(ports.beforePermission ? { beforePermission: ports.beforePermission } : {}),
  });
}
function installAgentTools(
  ports: Parameters<typeof agentRuntime>[0],
  services: { agents: AgentTasks; inputs: PendingInputs; messages: Messages },
): void {
  const { store, sessionId } = ports;
  const { agents, inputs, messages } = services;
  const fallback = ports.config.profile.approvals?.mode ?? 'ask';
  if (ports.adapters.registry)
    registerAgentTools({
      registry: ports.adapters.registry,
      agents,
      answer: (value) => inputs.answerVoice(value),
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
      askAnswer: (id, text) => messages.answer(id, text),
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
  externals,
}: {
  ports: Parameters<typeof agentRuntime>[0];
  agents: AgentTasks;
  processes: AgentProcess;
  externals: Map<string, AgentBackendInstance>;
}): void {
  const registry = agentBackends({
    ...(ports.adapters.builtin ? { builtin: ports.adapters.builtin } : {}),
    processes,
    ...admissionPorts(ports.adapters),
    processLimit: ports.config.profile.agent_process_limit ?? 4,
    ...(ports.config.profile.approval_programs
      ? { approvalPrograms: ports.config.profile.approval_programs }
      : {}),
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
      name,
      config,
      cwd: ports.cwd,
      ...(ports.adapters.sources ? { sources: ports.adapters.sources } : {}),
    });
    requireEffectGuarantee(
      instance.backend.capabilities.effectGuarantee,
      config.minimum_effect_guarantee ?? ports.config.profile.minimum_effect_guarantee,
    );
    if (instance.receive) externals.set(name, instance);
    agents.register(name, id, instance.backend, instance.connect, config.startTimeoutMs);
  }
}

function stateAttention(
  store: Store,
  sessionId: SessionId,
  presentation: { maxChars: number; truncated: string },
) {
  return new StateAttention(() => {
    const records = store
      .records(sessionId)
      .filter((record) =>
        record.id.startsWith('msg_')
          ? ['queued', 'uncertain'].includes(record.state)
          : record.id.startsWith('req_')
            ? record.state === 'open' || data(record.data)['forward_failed'] === true
            : record.id.startsWith('task_') && data(record.data)['noticePending'] === true,
      );
    return {
      count: new Set(records.map((record) => attentionIdentity(store, record))).size,
      summary: compactState({ records }, presentation.maxChars),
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
