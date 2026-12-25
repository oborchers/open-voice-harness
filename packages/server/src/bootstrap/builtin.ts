import { profileText } from '@ovh/core';
import type { EffectGate, Store } from '@ovh/core';
import { sdkModelProvider } from '@ovh/live';
import type {
  AgentSubmission,
  ExternalEnvelope,
  LiveTool,
  ModelConfig,
  ModelProvider,
  ModelUsageObserver,
  ProfileText,
  TaskEffectGate,
} from '@ovh/core/contracts';
import { modelAccess } from '../platform/model';
import { modelUsage } from './usage';
import { instructionReader } from './instruction-reader';
import type { SecretOptions } from '../platform/secrets';

export interface BuiltinPorts {
  envelope: (text: string) => ExternalEnvelope;
  effects: TaskEffectGate;
  tools: () => LiveTool[];
  instructions: () => ProfileText;
  captureContext: () => <T>(work: () => T) => T;
  model: (config: ModelConfig) => ModelProvider;
  modelForTask?: (config: ModelConfig, input: AgentSubmission) => ModelProvider;
}
export function builtinPorts(
  services: {
    tools: { modelDefinitions(task?: boolean): LiveTool[] };
    ruleState: { prompt(): string; captureContext: BuiltinPorts['captureContext'] };
    envelope: (text: string) => ExternalEnvelope;
    usageStore?: Store;
    voiceTools: { withoutSpareCall(tools: LiveTool[]): LiveTool[] };
  },
  gate: EffectGate,
  secrets: SecretOptions,
  readOnly = () => false,
): BuiltinPorts {
  const { usageStore } = services;
  const catalog = () =>
    services.voiceTools.withoutSpareCall(
      services.tools
        .modelDefinitions(true)
        .filter(
          (tool) =>
            !['agent_working_folder', 'artifact', 'call_control', instructionReader].includes(
              tool.name,
            ) &&
            (!readOnly() || tool.effect === 'read'),
        ),
    );
  // A provider can receive and bill for an inference even when its response is lost.
  const model = (config: ModelConfig, usage?: ModelUsageObserver) =>
    sdkModelProvider({
      config,
      ...modelAccess(config, secrets),
      maxRetries: 0,
      ...(usage ? { usage } : {}),
    });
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
              : allowedTools.filter((name) => name !== instructionReader),
          },
        ),
      cancel: (taskId) => gate.cancel(taskId),
    },
    tools: catalog,
    instructions: () => profileText(services.ruleState.prompt()),
    captureContext: services.ruleState.captureContext,
    model,
    ...(usageStore
      ? {
          modelForTask: (config, input) => model(config, builtinUsage(usageStore, input)(config)),
        }
      : {}),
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
