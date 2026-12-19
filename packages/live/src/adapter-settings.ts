import { InputError, LiveConnectionRejected } from '@ovh/core/contracts';
import type {
  LiveAdapterDescriptor,
  LiveAdapterInput,
  LiveConnectionConfig,
  LiveDetection,
} from '@ovh/core/contracts';
import type { GptConnectionOptions as ConnectionOptions } from './generated/provider-contracts';
import { GptConnectionOptions, GptLiveOptions } from './generated/provider-validators';

export function modelAndVoice({ settings }: LiveAdapterInput): LiveConnectionConfig {
  const { model, voice } = settings;
  return {
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof voice === 'string' ? { voice } : {}),
  };
}

export function detectionSettings({ settings }: LiveAdapterInput): LiveDetection {
  const {
    interruptionSource,
    startSensitivity,
    endSensitivity,
    prefixPaddingMs,
    silenceDurationMs,
  } = settings;
  return {
    ...(interruptionSource === 'local' || interruptionSource === 'provider'
      ? { interruptionSource }
      : {}),
    ...(startSensitivity === 'low' || startSensitivity === 'high' ? { startSensitivity } : {}),
    ...(endSensitivity === 'low' || endSensitivity === 'high' ? { endSensitivity } : {}),
    ...(typeof prefixPaddingMs === 'number' ? { prefixPaddingMs } : {}),
    ...(typeof silenceDurationMs === 'number' ? { silenceDurationMs } : {}),
  };
}

export function gptConnection(input: LiveAdapterInput): LiveConnectionConfig {
  const {
    responsesModel,
    responsesEffort,
    delegation,
    confirmationTimeoutSeconds,
    audioFormat,
    wakeThreshold,
  } = input.settings;
  const options = {
    ...(typeof responsesModel === 'string' ? { backendModel: responsesModel } : {}),
    ...(typeof responsesEffort === 'string' ? { backendEffort: responsesEffort } : {}),
    ...(delegation === 'client' || delegation === 'responses' ? { delegation } : {}),
    ...(typeof confirmationTimeoutSeconds === 'number' ? { confirmationTimeoutSeconds } : {}),
    ...(audioFormat === 'pcm24' ||
    audioFormat === 'pcm16' ||
    audioFormat === 'pcmu' ||
    audioFormat === 'pcma'
      ? { audioFormat }
      : {}),
    ...(typeof wakeThreshold === 'number' ? { wakeThreshold } : {}),
    ...(input.options === undefined ? {} : { provider: input.options }),
  };
  return { ...modelAndVoice(input), options };
}

export function validateGptOptions(options: LiveAdapterInput['options']): void {
  if (options === undefined || GptLiveOptions(options)) return;
  throw new InputError('Invalid Live adapter options');
}

export function gptConnectionOptions(options: LiveAdapterInput['options']): ConnectionOptions {
  if (options === undefined) return {};
  if (GptConnectionOptions(options)) return options;
  throw new LiveConnectionRejected('Invalid Live connection options');
}

export function noOptions(options: LiveAdapterInput['options']): void {
  if (options !== undefined) throw new InputError('This Live adapter has no nested options');
}

export const typedResponseSpoken: LiveAdapterDescriptor['settings'][number] = {
  key: 'typedResponseSpoken',
  label: 'Read text-model answers aloud',
  description:
    'Read answers from the separate text model during a call. Off keeps them in text and voice context only.',
  kind: 'boolean',
  writable: 'browser',
  default: false,
};

export const betweenCallMessagesSpoken: LiveAdapterDescriptor['settings'][number] = {
  key: 'betweenCallMessagesSpoken',
  label: 'Read messages received between calls',
  description:
    'Deliver notices and questions at the start of the next call in the same conversation. Off keeps them available on request. Internal results stay on request.',
  kind: 'boolean',
  writable: 'browser',
  default: true,
};
