import type { JsonValue } from '@ovh/core/contracts';

type Schema = { [key: string]: JsonValue };

function record(value: JsonValue | undefined): Schema | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function nodes(schema: Schema): JsonValue[] {
  const branches = schema['anyOf'];
  return [
    ...Object.values(record(schema['properties']) ?? {}),
    ...(schema['items'] === undefined ? [] : [schema['items']]),
    ...(Array.isArray(branches) ? branches : []),
  ];
}

/** An object that is meant to take fields it does not name. */
function openByDesign(schema: Schema): boolean {
  const additional = schema['additionalProperties'];
  return additional === true || record(additional) !== undefined;
}

/** Whether any object in the schema lets a field be left out, or takes fields it does not name. */
export function hasOptionalFields(value: JsonValue | undefined): boolean {
  const schema = record(value);
  if (!schema) return false;
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  return (
    openByDesign(schema) ||
    Object.keys(record(schema['properties']) ?? {}).some((name) => !required.includes(name)) ||
    nodes(schema).some(hasOptionalFields)
  );
}

function nullable(value: JsonValue): JsonValue {
  const schema = record(value);
  if (!schema) return value;
  const { type, anyOf } = schema;
  const values = schema['enum'];
  const types = typeof type === 'string' ? [type] : type;
  return {
    ...schema,
    ...(Array.isArray(types) && !types.includes('null') ? { type: [...types, 'null'] } : {}),
    ...(Array.isArray(values) && !values.includes(null) ? { enum: [...values, null] } : {}),
    ...(Array.isArray(anyOf) && !anyOf.some((branch) => record(branch)?.['type'] === 'null')
      ? { anyOf: [...anyOf, { type: 'null' }] }
      : {}),
  };
}

/**
 * OpenAI strict mode takes no optional field. Each one becomes required and may be null, which the
 * tool registry reads as left out.
 */
function strictParameters(value: JsonValue): JsonValue {
  const schema = record(value);
  if (!schema) return value;
  const properties = record(schema['properties']);
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  const { items, anyOf } = schema;
  return {
    ...schema,
    ...(properties && {
      properties: Object.fromEntries(
        Object.entries(properties).map(([name, field]) => [
          name,
          required.includes(name) ? strictParameters(field) : nullable(strictParameters(field)),
        ]),
      ),
      required: Object.keys(properties),
    }),
    ...(items === undefined ? {} : { items: strictParameters(items) }),
    ...(Array.isArray(anyOf) ? { anyOf: anyOf.map(strictParameters) } : {}),
  };
}

/**
 * The Responses API turns an omitted `strict` into strict mode where it can, which would make every
 * optional field mandatory and close an open object. Such a function says false unless configured.
 */
export function strictFunction(parameters: JsonValue, configured?: boolean) {
  const strict = configured ?? (hasOptionalFields(parameters) ? false : undefined);
  return {
    parameters: strict ? strictParameters(parameters) : parameters,
    ...(strict === undefined ? {} : { strict }),
  };
}
