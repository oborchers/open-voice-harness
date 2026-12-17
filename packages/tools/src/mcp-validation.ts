import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import Ajv2020 from 'ajv/dist/2020.js';
import type { AnySchema, ValidateFunction } from 'ajv';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

interface ValidatedRoute {
  schema: Tool['inputSchema'];
  validate?: ValidateFunction;
}

export class McpValidation {
  private readonly draft07 = addFormats(
    new Ajv({ strict: false, strictSchema: true, addUsedSchema: false }),
  );
  private readonly draft2020 = addFormats(
    new Ajv2020({ strict: false, strictSchema: true, addUsedSchema: false }),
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
