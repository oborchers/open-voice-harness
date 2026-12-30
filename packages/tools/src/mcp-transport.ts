import { redactDiagnostic, type McpRuntime, type McpSource } from '@ovh/core/contracts';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { sessionAwareFetch } from './mcp-client-support';
import type { McpObservationPort } from './mcp-client-port';
import { mcpMessageBytes } from './mcp-limits';
import { mcpHttpDiagnostics } from './mcp-http-diagnostics';
import type { McpOAuth } from './mcp-oauth';
import { julyExchange } from './mcp-july';

export class McpTransport {
  secrets: string[] = [];
  private stderr: (() => void) | undefined;
  constructor(
    private readonly source: McpSource,
    private readonly runtime: McpRuntime,
    private readonly requestFetch: McpRuntime['fetch'],
    private readonly observation: McpObservationPort['observation'],
  ) {}
  create(oauth: McpOAuth | undefined): Transport {
    const config = this.source.config;
    if (config.transport === 'stdio' && config.command) {
      const env = this.runtime.environment(config.env_vars ?? []);
      this.secrets = (config.env_vars ?? []).flatMap((name) => (env[name] ? [env[name]] : []));
      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env,
        cwd: this.runtime.cwd,
        stderr: 'pipe',
        maxBufferSize: mcpMessageBytes,
      });
      this.captureStderr(transport);
      return transport;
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
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers },
      fetch: julyExchange(
        sessionAwareFetch(
          mcpHttpDiagnostics(oauth ? oauth.fetch : this.requestFetch, {
            scheduler: this.runtime.scheduler,
            hash: (text) => this.runtime.digest.hash(text),
            redact: (text) => redactDiagnostic(oauth?.redact(text) ?? text, this.secrets),
            observe: (event) => this.observation('transport', event),
          }),
        ),
      ),
    });
  }
  private captureStderr(transport: StdioClientTransport): void {
    const secrets = this.secrets;
    let tail = '';
    const decoder = new TextDecoder();
    const flush = () => {
      const text = tail + decoder.decode();
      tail = '';
      if (text) this.runtime.stderr?.(this.source.name, redactDiagnostic(text, secrets));
    };
    this.stderr = flush;
    transport.stderr
      ?.on('data', (chunk: Uint8Array) => {
        tail = (tail + decoder.decode(chunk, { stream: true })).slice(-8192);
      })
      .on('end', flush);
  }
  flush(): void {
    this.stderr?.();
    this.stderr = undefined;
  }
}
