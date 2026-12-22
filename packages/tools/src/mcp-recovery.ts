import type { JsonValue, ToolInvocation } from '@ovh/core/contracts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ValidateFunction } from 'ajv';
import type { McpClient } from './mcp-client';
import type { McpRoute } from './mcp-projection';

function fields(value: JsonValue): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

type Discover = (server: string, signal?: AbortSignal, cursor?: string) => Promise<JsonValue>;
interface Recovery {
  controller: AbortController;
  work: Promise<JsonValue | undefined>;
  users: number;
}

/** Coalesce catalog reads only. A recovery never stores or repeats an action. */
export class McpRecovery {
  private readonly pending = new Map<McpClient, Recovery>();
  constructor(
    private readonly discover: Discover,
    private readonly gate?: ToolInvocation,
  ) {}
  active(server: McpClient): boolean {
    return this.pending.has(server);
  }
  async recover(server: McpClient, signal?: AbortSignal): Promise<JsonValue | undefined> {
    signal?.throwIfAborted();
    let pending = this.pending.get(server);
    if (!pending || pending.controller.signal.aborted) {
      const controller = new AbortController();
      const recovery: Recovery = {
        controller,
        users: 0,
        work: this.recoverCatalog(server, controller.signal).finally(() => {
          if (this.pending.get(server) === recovery) this.pending.delete(server);
        }),
      };
      this.pending.set(server, recovery);
      pending = recovery;
    }
    return waitForRecovery(pending, signal);
  }
  private async recoverCatalog(server: McpClient, signal?: AbortSignal) {
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const input = { server: server.source.name, cursor };
      const result = this.gate
        ? (JSON.parse(
            (await this.gate.invoke('mcp_discover', input, undefined, true, signal)).text,
          ) as {
            status: string;
            result: JsonValue;
          })
        : {
            status: 'succeeded',
            result: await this.discover(input.server, signal, cursor ?? undefined),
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

async function waitForRecovery(recovery: Recovery, signal?: AbortSignal) {
  recovery.users++;
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.race([recovery.work, cancelled.promise]);
  } finally {
    signal?.removeEventListener('abort', abort);
    if (--recovery.users === 0) recovery.controller.abort();
  }
}

interface RetryableRoute {
  server: McpClient;
  tool: string;
  schema: Tool['inputSchema'];
  validate?: ValidateFunction;
}

/** Only the owning integration can promise that repeating a keyed call has no second effect. */
export function retryableArguments(
  route: RetryableRoute,
  input: JsonValue,
  callId: string,
): JsonValue | undefined {
  const key = route.server.source.config.idempotency_keys?.[route.tool];
  if (!key || !Object.hasOwn(route.schema.properties ?? {}, key)) return;
  const args = fields(input);
  const effective = { ...args, [key]: args[key] ?? callId };
  if (typeof effective[key] !== 'string' || !effective[key].trim()) return;
  return route.validate?.(effective) ? effective : undefined;
}

interface McpRouteRecoveryPort {
  readonly routes: ReadonlyMap<string, McpRoute>;
  readonly recovery: McpRecovery;
  available(name: string): McpClient | undefined;
}

export async function recoverMcpRoute(
  port: McpRouteRecoveryPort,
  previous: McpRoute | undefined,
  name: string,
  signal?: AbortSignal,
) {
  try {
    previous?.server.grantStatus();
    if (
      // An unreachable server is not asked for its catalog first. The call itself is the attempt.
      previous?.server.source.config.transport === 'http' &&
      !previous.server.awaitingReturn &&
      port.available(previous.server.source.name) === previous.server &&
      (previous.server.status !== 'ready' ||
        !port.routes.has(name) ||
        port.recovery.active(previous.server))
    ) {
      return await port.recovery.recover(previous.server, signal);
    }
  } catch {
    signal?.throwIfAborted();
    return { status: 'failed', reason: 'MCP catalog recovery failed' };
  }
}
