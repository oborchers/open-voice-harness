import type { JsonValue } from '@ovh/core/contracts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpClient } from './mcp-client';
import { providerSchema, type Tools } from './registry';

export function mcpProjection(
  server: McpClient,
  tool: Tool,
  name: string,
  registry: Tools | undefined,
  existing: { source: string; description: string | undefined },
) {
  const descriptor = server.redact({ ...tool, name, toolName: tool.name }) as Record<
    string,
    JsonValue
  >;
  const annotations = descriptor['annotations'] as Record<string, JsonValue> | undefined;
  const title = descriptor['title'] || annotations?.['title'];
  const displayName = typeof title === 'string' && title ? { displayName: title } : {};
  const value = descriptor['description'];
  const description = typeof value === 'string' ? value : '';
  const externalDescription =
    existing.description ?? registry?.externalDescription(existing.source, description);
  if (externalDescription) descriptor['description'] = externalDescription;
  const native = {
    name,
    description: externalDescription ?? description,
    parameters: withoutAnnotations(descriptor['inputSchema']!),
  };
  return {
    descriptor,
    displayName,
    externalDescription,
    native,
    bytes: new TextEncoder().encode(JSON.stringify(native)).byteLength,
    supported: providerSchema(tool.inputSchema),
  };
}

function withoutAnnotations(schema: JsonValue): JsonValue {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const result = { ...schema };
  delete result['description'];
  delete result['title'];
  const properties = result['properties'];
  if (properties && typeof properties === 'object' && !Array.isArray(properties))
    result['properties'] = Object.fromEntries(
      Object.entries(properties).map(([name, value]) => [name, withoutAnnotations(value)]),
    );
  const items = result['items'];
  if (items !== undefined) result['items'] = withoutAnnotations(items);
  const additional = result['additionalProperties'];
  if (typeof additional === 'object')
    result['additionalProperties'] = withoutAnnotations(additional);
  const alternatives = result['anyOf'];
  if (Array.isArray(alternatives)) result['anyOf'] = alternatives.map(withoutAnnotations);
  return result;
}
