import type { JsonValue, McpInvocationOptions, ToolExecutionContext } from '@ovh/core/contracts';
import { McpSessionRejected } from './mcp-client-support';
import { describeInvalidArguments } from './mcp-validation';
import { mcpValue } from './mcp-limits';
import { qualifiedMcpName } from './mcp-routes';
import { callMcpRoute, fields } from './mcp-voice-call';
import type { McpToolsPort } from './mcp-tools-port';

export class McpInvoke {
  constructor(private readonly port: McpToolsPort) {}
  async invoke(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: McpInvocationOptions,
  ): Promise<JsonValue> {
    await this.port.prepare(name, signal);
    const gate =
      (options?.attachmentSubmission ? this.port.attachmentGate : undefined) ?? this.port.gate;
    const result = gate
      ? (
          JSON.parse(
            (
              await gate.invoke(
                'mcp_call',
                {
                  name,
                  arguments: JSON.stringify(input),
                },
                undefined,
                true,
                signal,
              )
            ).text,
          ) as { result: JsonValue }
        ).result
      : await this.execute(name, input, signal);
    return mcpValue(this.port.results.resolve(result));
  }
  async search(
    server: string,
    tool: string,
    input: JsonValue,
    signal: AbortSignal,
  ): Promise<JsonValue> {
    if (!this.port.gate) throw new Error('MCP search unavailable');
    const client = this.port.available(server);
    if (
      client?.source.source === 'codex' &&
      client.source.config.transport === 'stdio' &&
      client.status !== 'ready'
    )
      throw new Error(
        'Imported MCP search requires explicit mcp_discover disclosure and discovery first',
      );
    const name = qualifiedMcpName(server, tool, this.port.runtime.digest);
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const args: JsonValue = cursor === null ? { server } : { server, cursor };
      const page = JSON.parse(
        (await this.port.gate.invoke('mcp_discover', args, undefined, true, signal)).text,
      ) as { status: string; result: { status?: string; nextCursor?: string | null } };
      if (page.status !== 'succeeded' || page.result.status !== 'ready') break;
      if (this.port.routes.has(name)) return this.invoke(name, input, signal);
      cursor = page.result.nextCursor ?? null;
      if (cursor !== null) {
        if (cursors.has(cursor)) break;
        cursors.add(cursor);
      }
    } while (cursor !== null);
    throw new Error('MCP search discovery unavailable');
  }
  /** An abort before the hand-over means the request never left, which the journal records. */
  async execute(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    context: ToolExecutionContext = {},
  ): Promise<JsonValue> {
    const { handOver } = context;
    let sent = false;
    try {
      return await this.send(name, input, signal, {
        ...context,
        ...(handOver ? { handOver: () => (sent = handOver()) } : {}),
      });
    } catch (error) {
      if (signal?.aborted && !sent) handOver?.();
      throw error;
    }
  }
  private unreachable(name: string) {
    const server = this.port.serverFor(name);
    return server ? this.port.servers.get(server)?.unreachable() : undefined;
  }
  /** Approval is tied to a known definition, so an unseen tool is explained instead of looked up. */
  private unknownTool(name: string, removed: boolean): JsonValue {
    const server = this.port.serverFor(name);
    if (removed || !server || this.port.available(server)?.status !== 'ready')
      return { status: 'unavailable' };
    return {
      status: 'failed',
      reason: `The request was not sent. MCP server ${server} is reachable, but this tool is not known in this conversation yet. Call mcp_discover with server ${server} and the tool name in tools. Repeat the call only if that finds the tool. Do not tell the caller that the recipient is unreachable.`,
    };
  }
  /** Images leave the result before it is paged, journalled or shown to a model. */
  private pack(result: JsonValue, source: string, { keepImages }: ToolExecutionContext) {
    return this.port.results.pack(keepImages ? keepImages(result) : result, source);
  }
  private async send(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    context: ToolExecutionContext = {},
    retry = true,
  ): Promise<JsonValue> {
    const previous = this.port.knownRoute(name);
    const failure = await this.port.recoverRoute(previous, name, signal);
    const notSent = () => {
      const server = this.port.serverFor(name);
      if (server) this.port.servers.get(server)?.notSent(context.invocationId);
      return 'not_sent' as const;
    };
    const stopped = (result: JsonValue) => ({
      ...fields(this.unreachable(name) ?? result),
      delivery: notSent(),
    });
    if (failure) return stopped(failure);
    signal?.throwIfAborted();
    const route = this.port.routes.get(name);
    if (!route) return stopped(this.unknownTool(name, previous !== undefined));
    const approvalKey = context.approvalKey ?? previous?.approvalKey;
    if (approvalKey !== undefined && route.approvalKey !== approvalKey)
      return {
        status: 'failed',
        delivery: notSent(),
        reason: 'MCP tool definition or account changed during approval',
      };
    const validate = this.port.validation.get(route);
    if (!validate)
      return {
        status: 'failed',
        delivery: notSent(),
        reason: 'Invalid or unsupported MCP input schema',
      };
    if (!validate(input))
      return {
        status: 'failed',
        delivery: notSent(),
        reason: describeInvalidArguments(validate.errors),
      };
    let result: JsonValue;
    try {
      result = await callMcpRoute(route, input, signal, context, this.port.tasks);
    } catch (error) {
      if (!(error instanceof McpSessionRejected)) throw error;
      if (retry) return this.send(name, input, signal, { ...context, approvalKey }, false);
      result = { status: 'unavailable', reason: 'session_expired', delivery: 'not_sent' };
    }
    return this.pack(result, `mcp:${route.server.source.name}/${route.tool}`, context);
  }
}
