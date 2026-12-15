import { profileText } from '@ovh/core';
import type { EffectGate, Store } from '@ovh/core';
import { sdkModelProvider } from '@ovh/live';
import type {
  AgentSubmission,
  ExternalEnvelope,
  LiveTool,
  ModelConfig,
  ModelProvider,
  ProfileText,
  TaskEffectGate,
} from '@ovh/core/contracts';
import { modelAccess } from '../platform/model';
import { modelUsage } from './usage';
import type { SecretOptions } from '../platform/secrets';

export interface BuiltinPorts {
  envelope: (text: string) => ExternalEnvelope;
  effects: TaskEffectGate;
  tools: () => LiveTool[];
  instructions: ProfileText;
  model: (config: ModelConfig, input?: AgentSubmission) => ModelProvider;
}
export function builtinPorts(
  services: {
    tools: { modelDefinitions(task?: boolean): LiveTool[] };
    prompt: string;
    envelope: (text: string) => ExternalEnvelope;
    usageStore?: Store;
  },
  gate: EffectGate,
  secrets: SecretOptions,
  readOnly = () => false,
): BuiltinPorts {
  const { usageStore } = services;
  const catalog = () =>
    services.tools
      .modelDefinitions(true)
      .filter(
        (tool) => tool.name !== 'agent_working_folder' && (!readOnly() || tool.effect === 'read'),
      );
  return {
    envelope: services.envelope,
    effects: {
      run: (call, signal, allowedTools) =>
        gate.run(
          {
            ...call,
            scope: 'builtin',
            providerCallId: `task:${call.taskId}:${call.step}:${call.index}`,
            providerGen: 0,
          },
          () => !signal.aborted,
          {
            signal,
            allowedTools: readOnly()
              ? allowedTools.filter((name) => catalog().some((tool) => tool.name === name))
              : allowedTools,
          },
        ),
      cancel: (taskId) => gate.cancel(taskId),
    },
    tools: catalog,
    instructions: profileText(services.prompt),
    // A provider can receive and bill for an inference even when its response is lost.
    model: (config, input) =>
      sdkModelProvider({
        config,
        ...modelAccess(config, secrets),
        maxRetries: 0,
        ...(input && usageStore ? { usage: builtinUsage(usageStore, input)(config) } : {}),
      }),
  };
}

function builtinUsage(store: Store, input: AgentSubmission) {
  const { taskId, sessionId, workingFolder } = input;
  const accepted = store.record(taskId);
  const executionRoute =
    accepted && 'conversationId' in accepted
      ? (accepted.data.executionRoute ?? 'unknown')
      : 'unknown';
  return modelUsage(store, {
    source: 'builtin',
    sessionId,
    taskId,
    executionRoute,
    ...(workingFolder ? { workingFolder } : {}),
  });
}
