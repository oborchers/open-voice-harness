import type { JsonValue, ToolInvocation } from '@ovh/core/contracts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ValidateFunction } from 'ajv';
import type { McpClient } from './mcp-client';

function fields(value: JsonValue): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** Coalesce catalog reads only. A recovery never stores or repeats an action. */
export class McpRecovery {
  private readonly pending = new Map<McpClient, Promise<JsonValue | undefined>>();
  constructor(
    private readonly ports: {
      gate?: ToolInvocation | undefined;
      discover(server: string, signal?: AbortSignal, cursor?: string): Promise<JsonValue>;
    },
  ) {}
  active(server: McpClient): boolean {
    return this.pending.has(server);
  }
  recover(server: McpClient, signal?: AbortSignal): Promise<JsonValue | undefined> {
    const pending = this.pending.get(server);
    if (pending) return pending;
    const recovery = this.recoverCatalog(server, signal).finally(() => {
      this.pending.delete(server);
    });
    this.pending.set(server, recovery);
    return recovery;
  }
  private async recoverCatalog(server: McpClient, signal?: AbortSignal) {
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const input = { server: server.source.name, cursor };
      const result = this.ports.gate
        ? (JSON.parse(
            (await this.ports.gate.invoke('mcp_discover', input, undefined, true, signal)).text,
          ) as {
            status: string;
            result: JsonValue;
          })
        : {
            status: 'succeeded',
            result: await this.ports.discover(input.server, signal, cursor ?? undefined),
          };
      if (result.status !== 'succeeded')
        return {
          status: result.status === 'denied' ? 'failed' : result.status,
          reason: 'MCP catalog recovery was not authorized or failed',
        };
      const page = fields(result.result);
      if (page['status'] !== 'ready')
        return { status: page['status'] === 'needs auth' ? 'needs auth' : 'unavailable' };
      cursor = typeof page['nextCursor'] === 'string' ? page['nextCursor'] : null;
      if (cursor !== null) {
        if (cursors.has(cursor)) return { status: 'failed', reason: 'MCP repeated cursor' };
        cursors.add(cursor);
      }
    } while (cursor !== null);
  }
}

interface RetryableRoute {
  tool: string;
  schema: Tool['inputSchema'];
  validate?: ValidateFunction;
}

/** These tools define request_id as an idempotency key. Other MCP tools are never replayed. */
export function retryableArguments(
  route: RetryableRoute,
  input: JsonValue,
  callId: string,
): JsonValue | undefined {
  if (
    !['ask_session', 'ask_chief'].includes(route.tool) ||
    !route.schema.properties?.['request_id']
  )
    return;
  const args = fields(input);
  const effective = { ...args, request_id: args['request_id'] ?? callId };
  return route.validate?.(effective) ? effective : undefined;
}
