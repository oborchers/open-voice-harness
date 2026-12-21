import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import Ajv2020 from 'ajv/dist/2020.js';
import type { AnySchema, ErrorObject, ValidateFunction } from 'ajv';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

interface ValidatedRoute {
  schema: Tool['inputSchema'];
  validate?: ValidateFunction;
}

const MAX_ERRORS = 3;
const MAX_NAMES = 12;
const MAX_NAME_LENGTH = 40;
const MAX_REASON_LENGTH = 400;

const clip = (text: string, max = MAX_NAME_LENGTH): string =>
  text.length > max ? `${text.slice(0, max - 3)}...` : text;

function describeError(error: ErrorObject): string {
  const params = error.params as Record<string, unknown>;
  const path = error.instancePath === '' ? 'arguments' : `field ${clip(error.instancePath)}`;
  if (error.keyword === 'additionalProperties') {
    const parent = error.parentSchema as
      | { properties?: Record<string, unknown>; patternProperties?: Record<string, unknown> }
      | undefined;
    const names = [
      ...Object.keys(parent?.properties ?? {}),
      ...Object.keys(parent?.patternProperties ?? {}).map((pattern) => `pattern ${pattern}`),
    ];
    const shown = names.slice(0, MAX_NAMES).map((name) => clip(name));
    const allowed =
      names.length === 0
        ? 'no fields are allowed'
        : `allowed fields: ${shown.join(', ')}${names.length > MAX_NAMES ? ', ...' : ''}`;
    return `unknown field "${clip(String(params['additionalProperty']))}" in ${path}; ${allowed}`;
  }
  if (error.keyword === 'required')
    return `missing required field "${clip(String(params['missingProperty']))}" in ${path}`;
  if (error.keyword === 'type') return `${path} must be ${clip(String(params['type']))}`;
  return `${path} ${clip(error.message ?? 'is invalid', 80)}`;
}

/** Names the failing fields and the allowed names, never the argument values. */
export function describeInvalidArguments(errors: ErrorObject[] | null | undefined): string {
  const unique = [...new Set((errors ?? []).slice(0, 10).map(describeError))];
  if (unique.length === 0) return 'Invalid MCP arguments';
  const reason = `Invalid MCP arguments: ${unique.slice(0, MAX_ERRORS).join('; ')}${
    unique.length > MAX_ERRORS ? '; ...' : ''
  }`;
  return clip(reason, MAX_REASON_LENGTH);
}

export class McpValidation {
  private readonly draft07 = addFormats(
    new Ajv({
      strict: false,
      strictSchema: true,
      addUsedSchema: false,
      allErrors: true,
      verbose: true,
    }),
  );
  private readonly draft2020 = addFormats(
    new Ajv2020({
      strict: false,
      strictSchema: true,
      addUsedSchema: false,
      allErrors: true,
      verbose: true,
    }),
  );
  get(route: ValidatedRoute): ValidateFunction | undefined {
    if (route.validate) return route.validate;
    const schema = route.schema as AnySchema;
    const dialect = route.schema['$schema'];
    const ajv =
      dialect === 'http://json-schema.org/draft-07/schema#' ? this.draft07 : this.draft2020;
    try {
      route.validate = ajv.compile(schema);
      return route.validate;
    } catch {
      return;
    } finally {
      ajv.removeSchema(schema);
    }
  }
}
