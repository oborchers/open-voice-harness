import { expect, test } from 'bun:test';
import { McpValidation, describeInvalidArguments } from '../../packages/tools/src/mcp-validation';

const schema = {
  type: 'object',
  required: ['message'],
  additionalProperties: false,
  properties: {
    message: { type: 'string' },
    antwort_abwarten: { type: 'boolean' },
    count: { type: 'integer' },
  },
} as const;

function reason(input: unknown, override: Record<string, unknown> = {}): string {
  const validate = new McpValidation().get({ schema: { ...schema, ...override } as never });
  expect(validate?.(input)).toBe(false);
  return describeInvalidArguments(validate?.errors);
}

test('an unknown field is named together with the allowed names', () => {
  const text = reason({ message: 'hi', antwoord_abwachten: true });
  expect(text).toContain('unknown field "antwoord_abwachten"');
  expect(text).toContain('allowed fields: message, antwort_abwarten, count');
});

test('a missing required field is named', () => {
  expect(reason({})).toBe('Invalid MCP arguments: missing required field "message" in arguments');
});

test('a wrong type names the field and the expected type', () => {
  expect(reason({ message: 'hi', count: 'secret-value' })).toBe(
    'Invalid MCP arguments: field /count must be integer',
  );
});

test('argument values never appear and the message stays bounded', () => {
  const long = 'SECRETVALUE'.repeat(500);
  const text = reason({ message: 5, count: long, antwort_abwarten: long, extra: long });
  expect(text).not.toContain('SECRETVALUE');
  expect(text.length).toBeLessThanOrEqual(400);
  expect(text).toEndWith('; ...');
});

test('many allowed names are capped', () => {
  const properties = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, {}]));
  const text = reason({ extra: 1 }, { properties, required: [] });
  expect(text).toContain('f11, ...');
  expect(text).not.toContain('f12');
});

test('allowed key patterns are listed', () => {
  const text = reason({ nope: 1 }, { patternProperties: { '^x': {} }, required: [] });
  expect(text).toContain('pattern ^x');
});

test('a schema without declared fields says no fields are allowed', () => {
  const text = reason({ nope: 1 }, { properties: undefined, required: [] });
  expect(text).toContain('no fields are allowed');
});

test('other constraints and nested paths are described without values', () => {
  const nested = {
    properties: { items: { type: 'array', items: { type: 'string', minLength: 3 } } },
    required: [],
  };
  const text = reason({ items: ['SECRETVALUE'.slice(0, 1)] }, nested);
  expect(text).toBe('Invalid MCP arguments: field /items/0 must NOT have fewer than 3 characters');
});

test('errors beyond the cap are summarised and duplicates collapse', () => {
  const properties = {
    a: { type: 'string' },
    b: { type: 'string' },
    c: { type: 'string' },
    d: { type: 'string' },
  };
  const text = reason({ a: 1, b: 1, c: 1, d: 1 }, { properties, required: [] });
  expect(text).toBe(
    'Invalid MCP arguments: field /a must be string; field /b must be string; field /c must be string; ...',
  );
});

test('an enum names the values that the schema allows', () => {
  const properties = { kind: { enum: ['notice', 'question'] } };
  const text = reason({ kind: 'SECRETVALUE' }, { properties, required: [] });
  expect(text).toBe('Invalid MCP arguments: field /kind must be one of: notice, question');
});

test('the branches of a union read as alternatives', () => {
  const properties = { at: { anyOf: [{ type: 'integer' }, { type: 'null' }] } };
  const text = reason({ at: 'SECRETVALUE' }, { properties, required: [] });
  expect(text).toBe(
    'Invalid MCP arguments: field /at must match one of the allowed forms ' +
      '(field /at must be integer or field /at must be null)',
  );
});

test('no detail yields the plain message', () => {
  expect(describeInvalidArguments(null)).toBe('Invalid MCP arguments');
});
