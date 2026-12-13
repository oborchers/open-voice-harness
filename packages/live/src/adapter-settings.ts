import { InputError, LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveAdapterInput, LiveConnectionConfig, LiveDetection } from '@ovh/core/contracts';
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
  // OpenAI allows up to 800 ms. Explicit values take precedence.
  const provider = input.toolProgress
    ? { acknowledgement_delay_ms: 800, ...input.options }
    : input.options;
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
    ...(provider === undefined ? {} : { provider }),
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
