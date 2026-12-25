import { clarifyTool } from '../packages/live/src/client-dispatcher';
import { instructionReaderDefinition } from '../packages/server/src/bootstrap/instruction-reader';

/** Every own tool and every one of its input fields must say what it takes. */
type Schema = Record<string, unknown>;
export interface DeclaredTool {
  name: string;
  description?: unknown;
  parameters: unknown;
}

function record(value: unknown): Schema {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Schema) : {};
}
const described = (value: unknown) => typeof value === 'string' && value.trim() !== '';

/** Field path to description, through nested objects, lists, alternatives and references. */
export function fieldDescriptions(
  schema: unknown,
  defs: Schema = {},
  path = '',
  seen: readonly string[] = [],
): [string, unknown][] {
  const node = record(schema);
  const reference = typeof node['$ref'] === 'string' ? node['$ref'].replace('#/$defs/', '') : '';
  const referenced =
    reference && !seen.includes(reference)
      ? fieldDescriptions(defs[reference], defs, path, [...seen, reference])
      : [];
  const fields = Object.entries(record(node['properties'])).flatMap(([name, value]) => {
    const field = path ? `${path}.${name}` : name;
    const own = record(value)['description'];
    const target = record(value)['$ref'];
    const inherited =
      typeof target === 'string'
        ? record(defs[target.replace('#/$defs/', '')])['description']
        : undefined;
    return [
      [field, own ?? inherited] as [string, unknown],
      ...fieldDescriptions(value, defs, field, seen),
    ];
  });
  const nested = [
    ...(node['items'] ? fieldDescriptions(node['items'], defs, `${path}[]`, seen) : []),
    ...(typeof node['additionalProperties'] === 'object'
      ? fieldDescriptions(node['additionalProperties'], defs, `${path}{}`, seen)
      : []),
    ...['anyOf', 'oneOf', 'allOf'].flatMap((key) =>
      ((node[key] ?? []) as unknown[]).flatMap((branch) =>
        fieldDescriptions(branch, defs, path, seen),
      ),
    ),
  ];
  return [...referenced, ...fields, ...nested];
}

export function undescribed(tools: readonly DeclaredTool[], defs: Schema = {}): string[] {
  return tools.flatMap(({ name, description, parameters }) => [
    ...(described(description) ? [] : [name]),
    ...fieldDescriptions(parameters, defs)
      .filter(([, value]) => !described(value))
      .map(([field]) => `${name}: ${field}`),
  ]);
}

/** Every section of the runtime schema whose entries name an input declares tools. */
export function schemaTools(schema: Schema): DeclaredTool[] {
  const defs = record(schema['$defs']);
  return Object.entries(schema)
    .filter(([key]) => key.startsWith('x-'))
    .flatMap(([section, entries]) =>
      Object.entries(record(entries)).flatMap(([name, value]) => {
        const { input, description } = record(value);
        return typeof input === 'string'
          ? [{ name: `${section}.${name}`, description, parameters: defs[input] }]
          : [];
      }),
    );
}

export async function checkToolDescriptions(): Promise<void> {
  const schema = (await Bun.file('schemas/runtime.json').json()) as Schema;
  // Two tools are declared in code because their bounds or their owner are not in the schema.
  const tools = [...schemaTools(schema), clarifyTool, instructionReaderDefinition(1)];
  const missing = undescribed(tools, record(schema['$defs']));
  if (missing.length) throw new Error(`Own tools without a description:\n${missing.join('\n')}`);
}

export async function toolDescriptionFixtures(): Promise<number> {
  const fixture = (await Bun.file('tests/fixtures/tool-descriptions.json').json()) as Schema;
  const found = undescribed(schemaTools(fixture), record(fixture['$defs']));
  const expected = fixture['rejected'] as string[];
  if (JSON.stringify(found) !== JSON.stringify(expected))
    throw new Error(`Guardrail did not reject undescribed tools: ${JSON.stringify(found)}`);
  return expected.length;
}
