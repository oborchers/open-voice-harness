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
const unfit = Symbol('unfit');

type Schema = { [key: string]: JsonValue };
type Projected = Schema | typeof unfit;

function isSchema(value: JsonValue | undefined): value is Schema {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function list(values: JsonValue | undefined): JsonValue[] | typeof unfit | undefined {
  if (values === undefined) return;
  if (!Array.isArray(values)) return unfit;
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
  const types = ([] as JsonValue[]).concat(value['type'] ?? []);
  // OpenAI refuses an array that does not say what it holds.
  if (types.includes('array') && !isSchema(value['items'])) return unfit;
  const nested = children(value);
  if (nested === unfit) return unfit;
  const kept = Object.entries(value).filter(([key]) => sent.has(key));
  // A free-form object says so, or OpenAI would close it on its own.
  const open =
    types.includes('object') && !value['properties'] && value['additionalProperties'] === undefined;
  const { format, const: only } = value;
  return {
    ...Object.fromEntries(kept),
    ...(typeof format === 'string' && formats.has(format) ? { format } : {}),
    ...(only === undefined ? {} : { enum: [only] }),
    ...nested,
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
  const { properties, additionalProperties, ...rest } = projected;
  // The root of a tool without fields stays as closed as the server left it.
  return {
    ...rest,
    properties: properties ?? {},
    ...(schema['additionalProperties'] === undefined ? {} : { additionalProperties }),
  };
}
