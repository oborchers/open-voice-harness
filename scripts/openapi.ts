import { operationDeprecation } from './contract-policy';

/** Runtime validation stays strict; annotated response enums advertise future values. */
export function openApiValue(value: unknown, path = 'components.schemas'): unknown {
  if (Array.isArray(value))
    return value.map((item, index) => openApiValue(item, `${path}.${index}`));
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown> & Parameters<typeof operationDeprecation>[0];
  if ('deprecated' in object || 'x-sunset' in object) operationDeprecation(object, path);
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key]) => key !== 'enum' || !('x-extensible-enum' in object))
      .map(([key, item]) => [key, openApiValue(item, `${path}.${key}`)]),
  );
}
