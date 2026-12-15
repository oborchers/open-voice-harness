import { profileText } from '@ovh/core';
import type { EffectGate } from '@ovh/core';
import { sdkModelProvider } from '@ovh/live';
import type {
  ExternalEnvelope,
  LiveTool,
  ModelConfig,
  ModelProvider,
  ProfileText,
  TaskEffectGate,
} from '@ovh/core/contracts';
import { modelAccess } from '../platform/model';
import type { SecretOptions } from '../platform/secrets';

export interface BuiltinPorts {
  envelope: (text: string) => ExternalEnvelope;
  effects: TaskEffectGate;
  tools: () => LiveTool[];
  instructions: ProfileText;
  model: (config: ModelConfig) => ModelProvider;
}
export function builtinPorts(
  services: {
    tools: { modelDefinitions(task?: boolean): LiveTool[] };
    prompt: string;
    envelope: (text: string) => ExternalEnvelope;
  },
  gate: EffectGate,
  secrets: SecretOptions,
  readOnly = () => false,
): BuiltinPorts {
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
    model: (config) => sdkModelProvider({ config, ...modelAccess(config, secrets), maxRetries: 0 }),
  };
}
