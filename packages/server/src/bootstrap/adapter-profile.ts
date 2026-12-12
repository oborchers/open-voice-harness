import { InputError } from '@ovh/core/contracts';
import type {
  AdapterProfile,
  AdapterSettingValue,
  LiveAdapterDescriptor,
  LiveAdapterInput,
  RuntimeConfig,
} from '@ovh/core/contracts';

type Field = LiveAdapterDescriptor['settings'][number];
export type AdapterValues = Record<string, AdapterSettingValue>;

export function profileValues(block: AdapterProfile | undefined): AdapterValues {
  return Object.fromEntries(
    Object.entries(block ?? {}).filter(
      (entry): entry is [string, AdapterSettingValue] =>
        entry[0] !== 'secrets' && entry[0] !== 'gptOptions',
    ),
  );
}

export function visibleField(field: Field, values: AdapterValues): boolean {
  const condition = field.visibleWhen;
  return !condition || values[condition.key] === condition.value;
}

export function adapterValues(descriptor: LiveAdapterDescriptor, values: AdapterValues) {
  const fields = new Map(descriptor.settings.map((field) => [field.key, field]));
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    if (!field || !validField(field, value))
      throw new InputError(`Invalid adapter setting: ${key}`);
  }
  return Object.fromEntries(
    descriptor.settings.flatMap((field) => {
      const value = Object.hasOwn(values, field.key) ? values[field.key] : field.default;
      return value === undefined ? [] : [[field.key, value]];
    }),
  );
}

export function validField(field: Field, value: AdapterSettingValue): boolean {
  switch (field.kind) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string' && value.trim().length > 0;
    case 'choice':
      return choiceAllowed(field, value);
    case 'integer':
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (field.kind !== 'integer' || Number.isInteger(value)) &&
        value >= (field.minimum ?? -Infinity) &&
        value <= (field.maximum ?? Infinity)
      );
  }
}

function choiceAllowed(field: Field, value: AdapterSettingValue): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  return (
    ['model', 'voice'].includes(field.key) ||
    Boolean(field.options?.some((option) => option.value === value))
  );
}

export function adapterInput(
  profile: RuntimeConfig['profile'],
  descriptor: LiveAdapterDescriptor,
  values: AdapterValues,
): LiveAdapterInput {
  const active = Object.fromEntries(
    descriptor.settings
      .filter((field) => visibleField(field, values) && Object.hasOwn(values, field.key))
      .map((field) => [field.key, values[field.key]!]),
  );
  const { model, voice, responsesModel, delegation, confirmationTimeoutSeconds } = active;
  const { gptOptions } = profile.live.adapters?.[descriptor.id] ?? {};
  return {
    settings: active,
    hasPrompt: Boolean(profile.prompt),
    transport: typeof active.transport === 'string' ? active.transport : descriptor.transports[0],
    contextLimit: typeof active.contextLimit === 'number' ? active.contextLimit : undefined,
    idle: profile.idle,
    localDetector: profile.detector,
    renewalMinSeconds: profile.recovery?.renewalMinSeconds,
    detection: detection(active),
    connection: {
      ...(typeof model === 'string' ? { model } : {}),
      ...(typeof voice === 'string' ? { voice } : {}),
      ...(typeof responsesModel === 'string' ? { backendModel: responsesModel } : {}),
      ...(delegation === 'client' || delegation === 'responses' || delegation === 'decisions'
        ? { delegation }
        : {}),
      ...(typeof confirmationTimeoutSeconds === 'number' ? { confirmationTimeoutSeconds } : {}),
      ...gptAudioSettings(active),
      ...(gptOptions ? { gptOptions } : {}),
    },
  };
}

function gptAudioSettings({
  audioFormat,
  wakeThreshold,
}: AdapterValues): Pick<LiveAdapterInput['connection'], 'audioFormat' | 'wakeThreshold'> {
  const format =
    audioFormat === 'pcm24' ||
    audioFormat === 'pcm16' ||
    audioFormat === 'pcmu' ||
    audioFormat === 'pcma'
      ? audioFormat
      : undefined;
  return {
    ...(format ? { audioFormat: format } : {}),
    ...(typeof wakeThreshold === 'number' ? { wakeThreshold } : {}),
  };
}

function detection(active: AdapterValues): LiveAdapterInput['detection'] {
  const {
    interruptionSource,
    startSensitivity,
    endSensitivity,
    prefixPaddingMs,
    silenceDurationMs,
  } = active;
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
