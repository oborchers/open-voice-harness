import { parseLiveAdapterDescriptor } from '@ovh/core';
import type { AdapterSettingValue, LiveAdapterDescriptor } from '@ovh/core/contracts';
import { validField } from './adapter-profile';

type Field = LiveAdapterDescriptor['settings'][number];

export function validateDescriptor(value: LiveAdapterDescriptor): void {
  const descriptor = parseLiveAdapterDescriptor(value);
  const { injection, appendTokens } = descriptor.context;
  if (injection !== 'unsupported' && appendTokens === undefined)
    throw new Error('Context injection requires appendTokens');
  unique(
    descriptor.secrets.map(({ slot }) => slot),
    'secret slot',
  );
  unique(
    descriptor.settings.map(({ key }) => key),
    'setting',
  );
  const fields = new Map(descriptor.settings.map((field) => [field.key, field]));
  for (const field of descriptor.settings) {
    if (field.kind === 'choice') {
      if (!field.options) throw new Error(`Missing choices: ${field.key}`);
      unique(
        field.options.map(({ value }) => value),
        `choice for ${field.key}`,
      );
    }
    if (field.default !== undefined && !declaredValue(field, field.default))
      throw new Error(`Invalid default: ${field.key}`);
    const condition = field.visibleWhen;
    if (!condition) continue;
    const target = fields.get(condition.key);
    if (!target || target === field || !declaredValue(target, condition.value))
      throw new Error(`Invalid visibleWhen: ${field.key}`);
  }
}

function declaredValue(field: Field, value: AdapterSettingValue): boolean {
  return field.kind === 'choice'
    ? Boolean(field.options?.some((option) => option.value === value))
    : validField(field, value);
}

function unique(values: string[], label: string): void {
  if (new Set(values).size !== values.length) throw new Error(`Duplicate Live adapter ${label}`);
}
