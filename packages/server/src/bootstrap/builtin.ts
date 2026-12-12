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
import { clientReadTools } from './client-policy';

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
  readOnly = () => false,
): BuiltinPorts {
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
              ? allowedTools.filter((name) => clientReadTools.includes(name))
              : allowedTools,
          },
        ),
      cancel: (taskId) => gate.cancel(taskId),
    },
    tools: () =>
      services.tools
        .modelDefinitions()
        .filter((tool) => !readOnly() || clientReadTools.includes(tool.name)),
    instructions: profileText(services.prompt),
    model: (config) => sdkModelProvider({ config, ...modelAccess(config, secrets) }),
  };
}
