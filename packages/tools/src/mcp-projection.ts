import type { ValidateFunction } from 'ajv';
import type { JsonValue, McpServerConfig } from '@ovh/core/contracts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { McpClient } from './mcp-client';
import type { Tools } from './registry';
import { declarableSchema } from './mcp-schema';
import { toolSummaryChars } from './context-limits';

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
  readOnly?: boolean;
  schema: Tool['inputSchema'];
  approvalKey: string;
  /** The full catalog entry, shown only when the tool is named. */
  entry: ReturnType<typeof mcpProjection>;
  validate?: ValidateFunction;
}

/** One short line per tool keeps a large catalog readable in one piece. */
function summarize(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim();
  const sentence = /^.+?[.!?](?= |$)/.exec(flat)?.[0] ?? flat;
  const characters = Array.from(sentence);
  return characters.length > toolSummaryChars
    ? characters.slice(0, toolSummaryChars - 1).join('') + '…'
    : sentence;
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
  const readOnly = annotations?.['readOnlyHint'] === true;
  const displayName = typeof title === 'string' && title ? { displayName: title } : {};
  const value = descriptor['description'];
  const description = typeof value === 'string' ? value : '';
  const externalDescription =
    existing.description ?? registry?.externalDescription(existing.source, description);
  if (externalDescription) descriptor['description'] = externalDescription;
  const parameters = declarableSchema(descriptor['inputSchema']!);
  const native = {
    name,
    description: externalDescription ?? description,
    parameters: parameters ?? {},
  };
  return {
    readOnly,
    descriptor,
    displayName,
    externalDescription,
    summary: summarize(description),
    native,
    bytes: new TextEncoder().encode(JSON.stringify(native)).byteLength,
    supported: parameters !== undefined,
  };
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

/** Validate declared replay keys across catalog pages, without treating later tools as missing. */
export class McpIdempotencyDiagnostics {
  private readonly catalogs = new Map<
    McpClient,
    {
      seen: Map<string, boolean>;
      warnings: string[];
    }
  >();
  clear(server: McpClient): void {
    this.catalogs.delete(server);
  }
  warnings(server: McpClient): string[] {
    return this.catalogs.get(server)?.warnings ?? [];
  }
  observe(
    server: McpClient,
    tools: Tool[],
    complete: boolean,
    log: (server: string, text: string) => void,
  ): void {
    const keys = server.source.config.idempotency_keys ?? {};
    const catalog = this.catalogs.get(server) ?? { seen: new Map<string, boolean>(), warnings: [] };
    for (const tool of tools) {
      const key = keys[tool.name];
      if (key) catalog.seen.set(tool.name, Object.hasOwn(tool.inputSchema.properties ?? {}, key));
    }
    const warnings = Object.entries(keys).flatMap(([tool, key]) => {
      const valid = catalog.seen.get(tool);
      if (valid === false)
        return [
          `idempotency_keys: tool "${tool}" has no input argument "${key}"; lost receipts remain unknown.`,
        ];
      if (valid === undefined && complete)
        return [
          `idempotency_keys: tool "${tool}" is missing from the catalog; lost receipts remain unknown.`,
        ];
      return [];
    });
    for (const warning of warnings) {
      if (!catalog.warnings.includes(warning))
        log(server.source.name, server.redact(warning) as string);
    }
    catalog.warnings = warnings;
    this.catalogs.set(server, catalog);
  }
}
