import { providerContracts } from './provider-contracts';
import { openApiValue } from './openapi';
import { pluginManifests } from './plugins';
import { artifact } from './artifacts';
import { format, resolveConfig } from 'prettier';
import type { JSONSchema4 } from 'json-schema';
import { compile } from 'json-schema-to-typescript';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import type { AnySchema } from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';

interface Route {
  request?: string;
  response?: string;
  redirect?: boolean;
  stream?: boolean;
  binary?: boolean;
  /** The request body is the raw bytes of a file. */
  binaryRequest?: boolean;
  idempotent?: boolean;
  parameters?: JSONSchema4[];
  conflict?: string;
  errors?: Record<string, string>;
}
const { 'x-live-provider-defs': privateDefinitions, ...schema } = (await Bun.file(
  'schemas/runtime.json',
).json()) as JSONSchema4 & {
  $id: string;
  $defs: Record<string, JSONSchema4>;
  'x-live-provider-defs': Record<string, JSONSchema4>;
  'x-message-tools': Record<string, { input: string; description: string }>;
  'x-agent-job-tools': Record<string, { input: string; description: string }>;
  'x-mailbox-tools': Record<string, { input: string; description: string }>;
  'x-canvas-tools': Record<string, { input: string; description: string }>;
  'x-decision-tools': Record<string, { input: string; description: string }>;
  'x-document-tools': Record<string, { input: string; description: string }>;
  'x-mcp': Record<string, { input: string; description: string; effect?: string }>;
  'x-builtins': Record<string, { input: string; description: string; effect?: string }>;
  'x-agent-tools': Record<string, { input: string; description: string; effect?: string }>;
  'x-typed-tools': Record<string, { input: string; description: string }>;
  'x-preview-tools': Record<string, { input: string; description: string }>;
  'x-routes': Record<string, Record<string, Route>>;
};
const check = process.argv.includes('--check');
const output = (path: string, value: string) => artifact(path, value, check);
await pluginManifests(output);
await providerContracts(privateDefinitions, schema.$defs, output);
/** A description beside a reference must not turn the named type into an inline copy. */
const typed = JSON.parse(JSON.stringify(schema), (_, value: unknown) => {
  if (!value || typeof value !== 'object') return value;
  const { $ref, ...rest } = value as JSONSchema4;
  const name = /^#\/\$defs\/([^/]+)$/.exec($ref ?? '')?.[1];
  // Only scalar targets: composed types keep their generated shape.
  const scalar = name && !schema.$defs[name]?.properties;
  return scalar && rest.description ? { ...rest, tsType: name } : value;
}) as typeof schema;
const types = await compile(typed, 'RuntimeContracts', {
  bannerComment: '/* Generated from schemas/runtime.json. Do not edit. */',
  unreachableDefinitions: true,
});
await output('packages/core/src/contracts/generated.ts', types);
await output(
  'packages/tools/src/generated/builtins.ts',
  "/* Generated from schemas/runtime.json. Do not edit. */\nimport type { LiveTool } from '@ovh/core/contracts';\nexport const builtinDefinitions: LiveTool[] = " +
    JSON.stringify(
      Object.entries(schema['x-builtins']).map(([name, entry]) => ({
        name,
        description: entry.description,
        effect: entry.effect,
        parameters: schema.$defs[entry.input],
      })),
    ) +
    ';\n',
);
await output(
  'packages/tools/src/generated/mcp.ts',
  "/* Generated from schemas/runtime.json. Do not edit. */\nimport type { LiveTool } from '@ovh/core/contracts';\nexport const mcpDefinitions = " +
    JSON.stringify(
      Object.fromEntries(
        Object.entries(schema['x-mcp']).map(([name, entry]) => [
          name,
          {
            name,
            description: entry.description,
            effect: entry.effect,
            parameters: schema.$defs[entry.input],
          },
        ]),
      ),
    ) +
    ' satisfies Record<string, LiveTool>;\n',
);
const agentDefinitions = Object.entries(schema['x-agent-tools']).map(([name, entry]) => ({
  name,
  description: entry.description,
  effect: entry.effect,
  parameters: schema.$defs[entry.input],
}));
/** What replaces a tool's own texts in the offer to a typed message. */
const typedDefinitions = Object.fromEntries(
  Object.entries(schema['x-typed-tools']).map(([name, entry]) => [
    name,
    { description: entry.description, parameters: schema.$defs[entry.input] },
  ]),
);
/** What the canvas preview adds to a tool: its text follows the tool's own, the fields replace them. */
const previewDefinitions = Object.fromEntries(
  Object.entries(schema['x-preview-tools']).map(([name, entry]) => [
    name,
    {
      description: `${schema['x-agent-tools'][name]!.description} ${entry.description}`,
      parameters: schema.$defs[entry.input],
    },
  ]),
);
await output(
  'packages/agents/src/generated/tools.ts',
  await format(
    "/* Generated from schemas/runtime.json. Do not edit. */\nimport type { LiveTool } from '@ovh/core/contracts';\nexport const agentDefinitions: LiveTool[] = " +
      JSON.stringify(agentDefinitions) +
      ";\nexport const typedDefinitions: Record<string, Pick<LiveTool, 'description' | 'parameters'>> = " +
      JSON.stringify(typedDefinitions) +
      ";\nexport const previewDefinitions: Record<string, Pick<LiveTool, 'description' | 'parameters'>> = " +
      JSON.stringify(previewDefinitions) +
      ';\n',
    {
      ...(await resolveConfig('packages/agents/src/generated/tools.ts')),
      filepath: 'packages/agents/src/generated/tools.ts',
    },
  ),
);
await output(
  'packages/live/src/generated/summary.ts',
  await format(
    '/* Generated from schemas/runtime.json. Do not edit. */\nexport const summarySchema = ' +
      JSON.stringify(schema.$defs['CompactionSummary'], (key, value: unknown) =>
        key === 'tsType' ? undefined : value,
      ) +
      ' as const;\n',
    {
      ...(await resolveConfig('packages/live/src/generated/summary.ts')),
      filepath: 'packages/live/src/generated/summary.ts',
    },
  ),
);
function messageSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(messageSchema);
  if (!value || typeof value !== 'object') return value;
  const { $ref, ...object } = value as Record<string, unknown>;
  if (typeof $ref === 'string')
    return messageSchema({ ...schema.$defs[$ref.replace('#/$defs/', '')], ...object });
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key]) => key !== 'tsType')
      .map(([key, item]) => [key, messageSchema(item)]),
  );
}
await output(
  'packages/server/src/ingress/generated/message-tools.ts',
  await format(
    '/* Generated from schemas/runtime.json. Do not edit. */\nexport const messageTools = ' +
      JSON.stringify(
        Object.entries(schema['x-message-tools']).map(([name, entry]) => ({
          name,
          description: entry.description,
          inputSchema: messageSchema(schema.$defs[entry.input]),
        })),
      ) +
      ';\n',
    {
      ...(await resolveConfig('packages/server/src/ingress/generated/message-tools.ts')),
      filepath: 'packages/server/src/ingress/generated/message-tools.ts',
    },
  ),
);
for (const domain of ['canvas', 'decision', 'document'] as const) {
  const path = `packages/server/src/ingress/generated/${domain}-tools.ts`;
  await output(
    path,
    await format(
      `/* Generated from schemas/runtime.json. Do not edit. */\nexport const ${domain}Tools = ` +
        JSON.stringify(
          Object.entries(schema[`x-${domain}-tools`]).map(([name, entry]) => ({
            name,
            description: entry.description,
            inputSchema: messageSchema(schema.$defs[entry.input]),
          })),
        ) +
        ';\n',
      { ...(await resolveConfig(path)), filepath: path },
    ),
  );
}
const ids = Object.entries(schema.$defs).filter(([name]) => name.endsWith('Id'));
const idFields = ids.map(([name, value]) => {
  const prefix = /^\^([a-z]+)_/.exec(value.pattern ?? '')?.[1];
  if (!prefix) throw new Error(`Missing ID pattern: ${name}`);
  return { name, prefix, pattern: value.pattern };
});
await output(
  'packages/core/src/contracts/id-kinds.ts',
  `/* Generated from schemas/runtime.json. Do not edit. */\nimport type { ${ids.map(([name]) => name).join(', ')} } from './generated';\n` +
    `export interface IdTypes { ${idFields.map((id) => `${id.prefix}: ${id.name};`).join(' ')} }\n` +
    `export const idPatterns = { ${idFields.map((id) => `${id.prefix}: new RegExp(${JSON.stringify(id.pattern)})`).join(', ')} };\n`,
);

const ajv = new Ajv({
  code: { source: true, esm: true },
  strict: false,
  // A rejection of an unknown field also names the allowed ones.
  verbose: true,
});
addFormats(ajv);
ajv.addSchema(schema as AnySchema);
const names = Object.keys(schema.$defs);
const exports = Object.fromEntries(names.map((name) => [name, `${schema.$id}#/$defs/${name}`]));
await output('packages/core/src/generated/validators.js', standaloneCode(ajv, exports) + '\n');
await output(
  'packages/core/src/generated/validators.d.ts',
  names
    .map(
      (name) =>
        `export function ${name}(data: unknown): data is import('../contracts/generated').${name};`,
    )
    .join('\n') + '\n',
);
const paths = Object.fromEntries(
  Object.entries(schema['x-routes']).map(([path, methods]) => [
    path,
    Object.fromEntries(
      Object.entries(methods).map(([method, route]) => [
        method,
        {
          operationId: `${method}_${path.replaceAll('/', '_')}`,
          ...(route.parameters ? { parameters: route.parameters } : {}),
          ...(route.idempotent
            ? {
                parameters: [
                  ...(route.parameters ?? []),
                  {
                    in: 'header',
                    name: 'Idempotency-Key',
                    required: true,
                    schema: { type: 'string', minLength: 1 },
                  },
                ],
              }
            : {}),
          ...(route.request
            ? {
                requestBody: {
                  required: true,
                  content: {
                    'application/json': {
                      schema: { $ref: `#/components/schemas/${route.request}` },
                    },
                  },
                },
              }
            : {}),
          ...(route.binaryRequest
            ? {
                requestBody: {
                  required: true,
                  content: {
                    'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
                  },
                },
              }
            : {}),
          ...(route.stream
            ? {
                parameters: [
                  { in: 'query', name: 'after', schema: { type: 'integer', minimum: 0 } },
                  { in: 'header', name: 'Last-Event-ID', schema: { type: 'integer', minimum: 0 } },
                ],
              }
            : {}),
          responses: {
            ...(route.redirect
              ? {
                  '303': {
                    description: 'Redirect to settings with the sign-in result',
                    headers: { Location: { schema: { type: 'string' } } },
                  },
                }
              : {
                  '200': {
                    description: 'Success',
                    content: {
                      [route.binary
                        ? '*/*'
                        : route.stream
                          ? 'text/event-stream'
                          : 'application/json']: {
                        schema: route.binary
                          ? { type: 'string', format: 'binary' }
                          : route.response
                            ? { $ref: `#/components/schemas/${route.response}` }
                            : {},
                      },
                    },
                  },
                }),
            ...Object.fromEntries(
              [
                ...new Set([
                  '400',
                  '401',
                  '403',
                  '404',
                  '409',
                  '410',
                  '500',
                  '503',
                  ...Object.keys(route.errors ?? {}),
                ]),
              ].map((code) => [
                code,
                {
                  description:
                    code === '500'
                      ? 'Internal server error'
                      : code === '503'
                        ? 'Service unavailable'
                        : 'Request rejected',
                  content: {
                    'application/json': {
                      schema: {
                        $ref: `#/components/schemas/${route.errors?.[code] ?? (code === '409' && route.conflict ? route.conflict : 'Error')}`,
                      },
                    },
                  },
                },
              ]),
            ),
          },
        },
      ]),
    ),
  ]),
);
const components: unknown = JSON.parse(
  JSON.stringify(schema.$defs).replaceAll('#/$defs/', '#/components/schemas/'),
);
await output(
  'schemas/openapi.json',
  JSON.stringify(
    {
      openapi: '3.1.1',
      info: { title: 'OVH runtime', version: '1.0.0' },
      paths: JSON.parse(
        JSON.stringify(paths).replaceAll('#/$defs/', '#/components/schemas/'),
      ) as unknown,
      components: { schemas: openApiValue(components) },
    },
    null,
    2,
  ) + '\n',
);

await output(
  'packages/server/src/ingress/generated/agent-status.ts',
  await format(
    '/* Generated from schemas/runtime.json. Do not edit. */\nexport const agentStatusTool = ' +
      JSON.stringify({
        name: 'agent_status',
        description: schema['x-agent-job-tools']['agent_status']!.description,
        inputSchema: schema.$defs[schema['x-agent-job-tools']['agent_status']!.input],
      }) +
      ' as const;\n',
    {
      ...(await resolveConfig('packages/server/src/ingress/generated/agent-status.ts')),
      filepath: 'packages/server/src/ingress/generated/agent-status.ts',
    },
  ),
);

await output(
  'packages/server/src/ingress/generated/agent-job-tools.ts',
  await format(
    '/* Generated from schemas/runtime.json. Do not edit. */\nexport const agentJobTools = ' +
      JSON.stringify(
        Object.entries(schema['x-agent-job-tools']).map(([name, entry]) => ({
          name,
          description: entry.description,
          inputSchema: messageSchema(schema.$defs[entry.input]),
        })),
      ) +
      ';\n',
    {
      ...(await resolveConfig('packages/server/src/ingress/generated/agent-job-tools.ts')),
      filepath: 'packages/server/src/ingress/generated/agent-job-tools.ts',
    },
  ),
);

await output(
  'packages/server/src/ingress/generated/mailbox-tools.ts',
  await format(
    '/* Generated from schemas/runtime.json. Do not edit. */\nexport const mailboxTools = ' +
      JSON.stringify(
        Object.entries(schema['x-mailbox-tools']).map(([name, entry]) => ({
          name,
          description: entry.description,
          inputSchema: messageSchema(schema.$defs[entry.input]),
        })),
      ) +
      ';\n',
    {
      ...(await resolveConfig('packages/server/src/ingress/generated/mailbox-tools.ts')),
      filepath: 'packages/server/src/ingress/generated/mailbox-tools.ts',
    },
  ),
);
