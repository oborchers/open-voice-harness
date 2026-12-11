import { profileText } from '@ovh/core';
import type { EffectGate } from '@ovh/core';
import { sdkModelProvider } from '@ovh/agents';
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
    tools: { modelDefinitions(): LiveTool[] };
    prompt: string;
    envelope: (text: string) => ExternalEnvelope;
  },
  gate: EffectGate,
  secrets: SecretOptions,
): BuiltinPorts {
  return {
    envelope: services.envelope,
    effects: {
      run: (call, signal, allowedTools) =>
        gate.run(
          {
            ...call,
            providerCallId: `task:${call.taskId}:${call.step}:${call.index}`,
            providerGen: 0,
          },
          () => !signal.aborted,
          { signal, allowedTools },
        ),
      cancel: (taskId) => gate.cancel(taskId),
    },
    tools: () => services.tools.modelDefinitions(),
    instructions: profileText(services.prompt),
    model: (config) => sdkModelProvider({ config, ...modelAccess(config, secrets) }),
  };
}
