import type { ValidateFunction } from 'ajv';
import type { JsonValue, McpServerConfig } from '@ovh/core/contracts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpClient } from './mcp-client';
import { providerSchema, type Tools } from './registry';

export function selectedTool(config: McpServerConfig, name: string): boolean {
  return (
    (!config.enabled_tools || config.enabled_tools.includes(name)) &&
    !config.disabled_tools?.includes(name)
  );
}
export interface McpRoute {
  server: McpClient;
  tool: string;
  displayName?: string;
  description: string | undefined;
  schema: Tool['inputSchema'];
  approvalKey: string;
  projectedBytes: number;
  validate?: ValidateFunction;
}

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

/** Old direct handlers remain guarded while a paginated recovery is in progress. */
export function forgetMcpRoutes(
  server: McpClient,
  routes: Map<string, McpRoute>,
  invalidated: Map<string, McpRoute>,
  registry: Tools | undefined,
  recoverable: boolean,
): void {
  if (!recoverable) clearInvalidatedMcpRoutes(server, new Map(), invalidated, registry);
  for (const [name, route] of routes) {
    if (route.server !== server) continue;
    const source = `mcp:${server.source.name}/${route.tool}`;
    if (recoverable) {
      registry?.withdrawTool(name, source);
      invalidated.set(name, route);
    } else registry?.removeTool(name, source);
    routes.delete(name);
  }
}

export function clearInvalidatedMcpRoutes(
  server: McpClient,
  routes: Map<string, McpRoute>,
  invalidated: Map<string, McpRoute>,
  registry?: Tools,
): void {
  for (const [name, route] of invalidated) {
    if (route.server !== server) continue;
    if (!routes.has(name)) registry?.removeTool(name, `mcp:${server.source.name}/${route.tool}`);
    invalidated.delete(name);
  }
}
