/** Runtime validation stays strict; annotated response enums advertise future values. */
export function openApiValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(openApiValue);
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key]) => key !== 'enum' || !('x-extensible-enum' in object))
      .map(([key, item]) => [key, openApiValue(item)]),
  );
}
