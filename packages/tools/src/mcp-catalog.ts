import type { JsonValue, McpContextInput } from '@ovh/core/contracts';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpError, type Tool } from '@modelcontextprotocol/sdk/types.js';
import {
  abortable,
  contextRequest,
  failureReason,
  lostResponse,
  rejectedSessionRequest,
  watchMcpCatalog,
} from './mcp-client-support';
import { transportErrors, type McpReadPort } from './mcp-client-port';
import { mcpFailureEvidence } from './mcp-observation';

export class McpCatalog {
  private warmed: ReturnType<McpCatalog['fetchPage']> | undefined;
  readonly changes = { tools: 0, resources: 0, prompts: 0 };
  constructor(
    private readonly port: McpReadPort,
    private readonly onToolsChanged?: () => void,
  ) {}
  clear(): void {
    this.warmed = undefined;
  }
  watch(client: Client): void {
    watchMcpCatalog(client, this.changes, () => {
      this.port.observation('catalog', { reason: 'catalog_changed' });
      this.warmed = undefined;
      this.onToolsChanged?.();
    });
  }
  warmCatalog(): void {
    if (this.warmed) return;
    const warm = this.fetchPage();
    this.warmed = warm;
    const discard = () => {
      if (this.warmed === warm) this.warmed = undefined;
    };
    void warm.then((page) => {
      if (!('tools' in page)) discard();
    }, discard);
  }
  async discover(cursor?: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.port.connecting) this.port.syncGrant();
    if (cursor === undefined && this.warmed) {
      const warm = this.warmed;
      const page = await abortable(warm, signal);
      if (this.warmed === warm) {
        this.warmed = undefined;
        if ('tools' in page) return page;
      }
    }
    return this.fetchPage(cursor, signal);
  }
  async freshCatalog(signal: AbortSignal) {
    this.warmed = undefined;
    const tools: Tool[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.fetchPage(cursor, signal);
      if (!('tools' in page)) return page;
      tools.push(...page.tools);
      cursor = page.nextCursor;
      if (cursor !== undefined) {
        if (cursors.has(cursor)) return { status: 'failed', reason: 'MCP repeated cursor' };
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    return { tools };
  }
  private async fetchPage(cursor?: string, signal?: AbortSignal) {
    try {
      return await this.port.read(async (client, options) => {
        if (!client.getServerCapabilities()?.tools) return { status: 'unsupported' };
        this.port.observation('catalog', { reason: 'catalog_requested' });
        const page = await client.listTools(cursor === undefined ? {} : { cursor }, options);
        this.port.observation('catalog', { reason: 'catalog_received' });
        return page;
      }, signal);
    } catch (error) {
      signal?.throwIfAborted();
      this.port.observation('catalog', mcpFailureEvidence(error));
      return this.readError(error);
    }
  }
  private readError(error: unknown): { status: string; reason?: string } {
    const unreachable = this.port.unreachable();
    if (unreachable) return unreachable as { status: string; reason: string };
    // A dropped session is not an outage, and a catalog or context read may be repeated.
    const rejected = rejectedSessionRequest(error);
    if (rejected || this.port.status === 'idle') {
      const reason = rejected ? 'session_expired' : failureReason(error);
      return lostResponse(reason, true) as { status: string; reason: string };
    }
    if (this.port.status !== 'ready') return { status: this.port.status };
    if (error instanceof McpError && !transportErrors.has(error.code))
      return this.port.redact({ status: 'failed', reason: error.message }) as {
        status: string;
        reason: string;
      };
    return { status: 'unavailable', reason: failureReason(error) };
  }
  async context(input: McpContextInput, signal?: AbortSignal): Promise<JsonValue> {
    try {
      const result = await this.port.read(
        (client, options) => contextRequest(client, input, options),
        signal,
      );
      return this.port.redact(result);
    } catch (error) {
      signal?.throwIfAborted();
      return this.readError(error);
    }
  }
}
