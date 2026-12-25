import type { JsonValue } from '@ovh/core/contracts';

/**
 * What a connected tool may declare to every provider. One unsupported keyword can fail a whole
 * session setup, so only the keywords below are sent. Schema structure that they cannot express keeps
 * the tool on mcp_call. Arguments are always checked against the server's full schema.
 */
const sent = new Set([
  'type',
  'title',
  'description',
  'enum',
  'required',
  'default',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
]);
const structural = [
  '$ref',
  '$dynamicRef',
  '$recursiveRef',
  'oneOf',
  'allOf',
  'not',
  'if',
  'patternProperties',
  'prefixItems',
  'contains',
  'dependencies',
  'dependentSchemas',
  'unevaluatedProperties',
  'unevaluatedItems',
];
const formats = new Set(['date-time', 'date', 'time']);
const types = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);
const isText = (value: JsonValue) => typeof value === 'string';
const isCount = (value: JsonValue) => Number.isInteger(value) && (value as number) >= 0;
/** A server can write anything. A value of the wrong shape could fail the session setup. */
const shapes: Record<string, (value: JsonValue) => boolean> = {
  type: (value) => {
    const named = ([] as JsonValue[]).concat(value);
    return named.length > 0 && named.every((type) => types.has(type as string));
  },
  title: isText,
  description: isText,
  enum: (value) => Array.isArray(value) && value.length > 0,
  required: (value) => Array.isArray(value) && value.every(isText),
  minimum: Number.isFinite,
  maximum: Number.isFinite,
  minLength: isCount,
  maxLength: isCount,
  minItems: isCount,
  maxItems: isCount,
};
const unfit = Symbol('unfit');

type Schema = { [key: string]: JsonValue };
type Projected = Schema | typeof unfit;

function isSchema(value: JsonValue | undefined): value is Schema {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function list(values: JsonValue | undefined): JsonValue[] | typeof unfit | undefined {
  if (values === undefined) return;
  if (!Array.isArray(values) || !values.length) return unfit;
  const projected = values.map(project);
  return projected.includes(unfit) ? unfit : (projected as Schema[]);
}

function fields(values: JsonValue | undefined): Schema | typeof unfit | undefined {
  if (values === undefined) return;
  if (!isSchema(values)) return unfit;
  const entries = Object.entries(values).map(([name, value]) => [name, project(value)] as const);
  if (entries.some(([, value]) => value === unfit)) return unfit;
  return Object.fromEntries(entries) as Schema;
}

/** The keywords that hold further schemas. */
function children(schema: Schema): Projected {
  const { items, additionalProperties: additional } = schema;
  const nested = {
    properties: fields(schema['properties']),
    items: items === undefined ? undefined : project(items),
    anyOf: list(schema['anyOf']),
    additionalProperties:
      additional === undefined || typeof additional === 'boolean'
        ? additional
        : project(additional),
  };
  const entries = Object.entries(nested).filter(([, value]) => value !== undefined);
  if (entries.some(([, value]) => value === unfit)) return unfit;
  return Object.fromEntries(entries) as Schema;
}

function project(value: JsonValue): Projected {
  if (!isSchema(value) || structural.some((keyword) => keyword in value)) return unfit;
  const kinds = ([] as JsonValue[]).concat(value['type'] ?? []);
  // OpenAI refuses an array that does not say what it holds.
  if (kinds.includes('array') && !isSchema(value['items'])) return unfit;
  if (Object.entries(value).some(([key, entry]) => shapes[key]?.(entry) === false)) return unfit;
  const nested = children(value);
  if (nested === unfit) return unfit;
  // A free-form object says so, or OpenAI would close it on its own.
  const open =
    kinds.includes('object') && !value['properties'] && value['additionalProperties'] === undefined;
  // The server's order of keywords stays, so that an unchanged schema is sent byte for byte.
  const entries = Object.entries(value).flatMap(([key, entry]): [string, JsonValue][] => {
    if (key === 'const') return [['enum', [entry]]];
    if (key === 'format') return formats.has(entry as string) ? [[key, entry]] : [];
    if (key in nested) return [[key, nested[key]!]];
    return sent.has(key) ? [[key, entry]] : [];
  });
  return {
    ...Object.fromEntries(entries),
    ...(open ? { additionalProperties: true } : {}),
  };
}

/** The declared parameters of a connected tool, or nothing when it needs mcp_call. */
export function declarableSchema(schema: JsonValue): JsonValue | undefined {
  if (!isSchema(schema) || schema['type'] !== 'object') return;
  // Both providers take no combination at the root.
  if (['anyOf', 'enum', 'const'].some((keyword) => keyword in schema)) return;
  const projected = project(schema);
  if (projected === unfit) return;
  const root: Schema = { ...projected, properties: projected['properties'] ?? {} };
  // The root of a tool without fields stays as closed as the server left it.
  if (schema['additionalProperties'] === undefined) delete root['additionalProperties'];
  return root;
}
