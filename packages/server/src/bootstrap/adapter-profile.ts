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
        entry[0] !== 'secrets' && entry[0] !== 'options',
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
    if (!field && (key === 'transport' || key === 'audioFormat'))
      throw new InputError(
        `Delete the line "${key} = ..." from [profile.live.adapters.${descriptor.id}]. ` +
          'This adapter always uses WebRTC.',
      );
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
    field.customChoice === true || Boolean(field.options?.some((option) => option.value === value))
  );
}

export function adapterInput(
  profile: RuntimeConfig['profile'],
  descriptor: LiveAdapterDescriptor,
  explicitSettings: AdapterValues,
): LiveAdapterInput {
  const values = adapterValues(descriptor, explicitSettings);
  const active = Object.fromEntries(
    descriptor.settings
      .filter((field) => visibleField(field, values) && Object.hasOwn(values, field.key))
      .map((field) => [field.key, values[field.key]!]),
  );
  const options = profile.live.adapters?.[descriptor.id]?.options;
  return {
    settings: active,
    explicitSettings,
    ...(options === undefined ? {} : { options }),
    hasPrompt: Boolean(profile.prompt),
    idle: profile.idle,
    localDetector: profile.detector,
    renewalMinSeconds: profile.recovery?.renewalMinSeconds,
  };
}
