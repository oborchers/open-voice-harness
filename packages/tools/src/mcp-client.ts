import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { boundedMcpText, boundedMcpResult, mcpLimits } from './mcp-limits';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { JsonValue, McpRuntime, McpSource } from '@ovh/core/contracts';
import { McpOAuth } from './mcp-oauth';

const transportErrors = new Set<number>([ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout]);

export class McpClient {
  private client: Client | undefined;
  private transport: Transport | undefined;
  private connecting: Promise<Client> | undefined;
  private epoch = 0;
  private retryAt = 0;
  private failures = 0;
  private blockedTokens = '';
  private oauth: McpOAuth | undefined;
  private secrets: string[] = [];
  private readonly requestFetch: McpRuntime['fetch'];
  status = 'idle';
  constructor(
    readonly source: McpSource,
    private readonly runtime: McpRuntime,
  ) {
    this.requestFetch = (input, init) =>
      runtime.fetch(input, init, {
        timeoutMs: source.config.timeout_ms ?? 1800000,
        maxBytes: mcpLimits.responseBytes,
      });
  }
  private authorization(): McpOAuth {
    this.oauth ??= new McpOAuth(this.source, { ...this.runtime, fetch: this.requestFetch });
    return this.oauth;
  }
  private createTransport(): Transport {
    const config = this.source.config;
    if (config.transport === 'stdio' && config.command) {
      const env = this.runtime.environment(config.env_vars ?? []);
      this.secrets = (config.env_vars ?? []).flatMap((name) => (env[name] ? [env[name]] : []));
      return new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env,
        cwd: this.runtime.cwd,
        stderr: 'ignore',
        maxBufferSize: mcpLimits.responseBytes,
      });
    }
    if (config.transport !== 'http' || !config.url) throw new Error('Unsupported MCP transport');
    const headers: { [name: string]: string } = {};
    if (config.bearer_token_env_var) {
      const key = this.runtime.environment([config.bearer_token_env_var])[
        config.bearer_token_env_var
      ];
      if (!key) throw new UnauthorizedError();
      this.secrets = [key];
      headers['Authorization'] = `Bearer ${key}`;
    }
    const oauth = config.oauth ? this.authorization() : undefined;
    return new StreamableHTTPClientTransport(new URL(config.url), {
      ...(oauth?.tokens() ? { authProvider: oauth } : {}),
      requestInit: { headers },
      fetch: this.requestFetch,
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    });
  }
  private async bounded<T>(
    work: (signal: AbortSignal) => Promise<T>,
    timeout = this.source.config.timeout_ms ?? 1800000,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const controller = new AbortController();
    let cancel: () => void = () => {};
    const limit = new Promise<never>((_, reject) => {
      cancel = this.runtime.scheduler.after(timeout, () => {
        controller.abort();
        reject(new Error('MCP timeout'));
      });
    });
    let rejectAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = () => {
        controller.abort();
        reject(new Error('MCP interrupted'));
      };
    });
    signal?.addEventListener('abort', rejectAbort, { once: true });
    try {
      return await Promise.race([work(controller.signal), limit, aborted]);
    } finally {
      cancel();
      signal?.removeEventListener('abort', rejectAbort);
    }
  }
  private async connect(): Promise<Client> {
    if (this.client) return this.client;
    if (this.status === 'needs auth' && JSON.stringify(this.oauth?.tokens()) === this.blockedTokens)
      throw new UnauthorizedError();
    if (this.runtime.now() < this.retryAt) throw new Error('MCP backoff');
    if (this.connecting) return this.connecting;
    const epoch = this.epoch;
    this.connecting = (async () => {
      const transport = this.createTransport();
      const client = new Client({ name: 'open-voice-harness', version: '0.1.0' });
      this.transport = transport;
      await this.bounded(
        (signal) => client.connect(transport, { signal }),
        this.source.config.timeout_ms ?? 5000,
      );
      if (epoch !== this.epoch) {
        await client.close();
        throw new Error('MCP interrupted');
      }
      this.client = client;
      this.status = 'ready';
      this.failures = 0;
      return client;
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }
  redact(value: unknown): JsonValue {
    let text = JSON.stringify(value);
    for (const secret of this.secrets) text = text.split(secret).join('[credential]');
    return JSON.parse(this.oauth?.redact(text) ?? text) as JsonValue;
  }
  private failure(error: unknown): void {
    if (error instanceof Error && error.message === 'MCP backoff') return;
    const unauthorized =
      error instanceof UnauthorizedError ||
      (error instanceof StreamableHTTPError && error.code === 401);
    this.status = unauthorized ? 'needs auth' : 'unavailable';
    if (this.status === 'needs auth') this.blockedTokens = JSON.stringify(this.oauth?.tokens());
    this.retryAt = this.runtime.now() + Math.min(60000, 1000 * 2 ** this.failures++);
    this.disconnect();
  }
  async discover(signal?: AbortSignal): Promise<Tool[] | undefined> {
    try {
      const client = await this.bounded(
        () => this.connect(),
        this.source.config.timeout_ms ?? 5000,
        signal,
      );
      signal?.throwIfAborted();
      const tools: Tool[] = [];
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        const page = await this.bounded(
          (signal) => client.listTools(cursor ? { cursor } : {}, { signal }),
          this.source.config.timeout_ms ?? 5000,
          signal,
        );
        tools.push(...page.tools);
        cursor = page.nextCursor;
        if (cursor && cursors.has(cursor)) throw new Error('MCP repeated cursor');
        if (cursor) cursors.add(cursor);
        if (tools.length > 1000) throw new Error('MCP catalog limit');
      } while (cursor);
      return tools;
    } catch (error) {
      signal?.throwIfAborted();
      this.failure(error);
      return;
    }
  }
  async call(name: string, input: JsonValue, signal?: AbortSignal): Promise<JsonValue> {
    try {
      const client = await this.bounded(() => this.connect(), undefined, signal);
      signal?.throwIfAborted();
      const args = input as { [key: string]: unknown };
      const result = await this.bounded(
        (signal) =>
          client.callTool({ name, arguments: args }, undefined, {
            signal,
            timeout: this.source.config.timeout_ms ?? 1800000,
          }),
        undefined,
        signal,
      );
      return boundedMcpResult(this.redact(result));
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof McpError && !transportErrors.has(error.code)) {
        const safe = this.redact({ reason: error.message }) as { reason: string };
        return { status: 'failed', reason: boundedMcpText(safe.reason, 2048, 'MCP error') };
      }
      this.failure(error);
      return { status: this.status };
    }
  }
  async login(signal?: AbortSignal): Promise<JsonValue> {
    signal?.throwIfAborted();
    if (this.source.config.transport !== 'http' || !this.source.config.oauth)
      return { status: 'unavailable' };
    this.retryAt = 0;
    this.disconnect();
    const result = await this.bounded(
      (requestSignal) => this.authorization().login(requestSignal),
      undefined,
      signal,
    );
    this.status = 'needs auth';
    return result;
  }
  private disconnect(): void {
    this.epoch++;
    const transport = this.transport;
    this.transport = undefined;
    this.client = undefined;
    if (transport) void transport.close().catch(() => {});
  }
  close(): void {
    this.disconnect();
    this.oauth?.close();
  }
}
