import type { JsonValue } from '@ovh/core/contracts';

function record(value: JsonValue | undefined): { [key: string]: JsonValue } | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

/**
 * A model may send null for a field that it means to leave out, and a strict provider makes it do
 * so. Both mean the same. A required field keeps its null, which then has a meaning of its own.
 */
export function omitNulls(schema: JsonValue | undefined, value: JsonValue): JsonValue {
  const node = record(schema);
  if (Array.isArray(value)) return value.map((item) => omitNulls(node?.['items'], item));
  const fields = record(value);
  const properties = record(node?.['properties']);
  if (!fields || !properties) return value;
  const required = Array.isArray(node?.['required']) ? node['required'] : [];
  return Object.fromEntries(
    Object.entries(fields).flatMap(([name, item]) =>
      item === null && Object.hasOwn(properties, name) && !required.includes(name)
        ? []
        : [[name, omitNulls(properties[name], item)]],
    ),
  );
}
