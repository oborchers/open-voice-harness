import { redactDiagnostic } from '@ovh/core/contracts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  McpError,
  ErrorCode,
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  PromptListChangedNotificationSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type {
  JsonValue,
  McpContextInput,
  McpRuntime,
  McpObservation,
  McpSource,
  UserTranscriptProof,
} from '@ovh/core/contracts';
import {
  abortable,
  authError,
  contextRequest,
  failureReason,
  sessionExpired,
  unsupportedDiscovery,
  McpBackoff,
} from './mcp-client-support';
import { mcpFailureEvidence } from './mcp-observation';
import { DiagnosticContext, type DiagnosticAttempt } from './mcp-diagnostic-context';
import { mcpMessageBytes } from './mcp-limits';
import { McpOAuth, type McpLogin } from './mcp-oauth';
import { JulyClient, julyHeaders, reuseStdio } from './mcp-july';
import {
  CancelTaskResultV2Schema,
  GetTaskResultV2Schema,
} from '@modelcontextprotocol/ext-tasks/core/v2';

function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const transportErrors = new Set<number>([ErrorCode.ConnectionClosed, ErrorCode.RequestTimeout]);

interface DispatchOptions {
  userTranscript?: UserTranscriptProof | undefined;
  callId?: string | undefined;
  attempt?: DiagnosticAttempt | undefined;
  dispatched?: () => void;
  dispatching?: (tasks: boolean, account: string | undefined) => JsonValue | void;
}

export class McpClient {
  private client: Client | undefined;
  private readonly expired = new WeakSet<Client>();
  private transport: Transport | undefined;
  private connecting: Promise<Client> | undefined;
  private warmed: ReturnType<McpClient['fetchPage']> | undefined;
  private epoch = 0;
  private retryAt = 0;
  private failures = 0;
  private oauth: McpOAuth | undefined;
  private loginFlow: McpOAuth | undefined;
  private secrets: string[] = [];
  private readonly diagnostics = new DiagnosticContext();
  private stderr: (() => void) | undefined;
  private readonly requestFetch: McpRuntime['fetch'];
  private readonly timeout: number;
  readonly changes = { tools: 0, resources: 0, prompts: 0 };
  status = 'idle';
  constructor(
    readonly source: McpSource,
    private readonly runtime: McpRuntime,
    private readonly onToolsChanged?: () => void,
  ) {
    this.timeout = source.config.timeout_ms ?? 1800000;
    this.requestFetch = (input, init) =>
      runtime.fetch(input, init, {
        maxBytes: mcpMessageBytes,
        timeoutMs: this.timeout,
      });
  }
  private observation(
    phase: McpObservation['phase'],
    evidence: Pick<
      McpObservation,
      'reason' | 'delivery' | 'code' | 'errorClass' | 'callId' | 'method' | 'traceId' | 'spanId'
    >,
    previousState = this.status,
  ): void {
    try {
      this.runtime.observe?.({
        server: this.source.name,
        transport: this.source.config.transport,
        previousState,
        state: this.status,
        phase,
        ...evidence,
      });
    } catch {
      // Diagnostics cannot change connection behavior or cause a remote action to repeat.
    }
  }
  private options(signal?: AbortSignal): RequestOptions {
    return {
      ...(signal ? { signal } : {}),
      timeout: this.timeout,
      onprogress: () => {},
      resetTimeoutOnProgress: true,
    };
  }
  private authorization(): McpOAuth {
    return new McpOAuth(this.source, { ...this.runtime, fetch: this.requestFetch });
  }
  private syncGrant(): void {
    if (!this.source.config.oauth) return;
    if (!this.oauth) {
      this.oauth = this.authorization();
    } else if (!this.oauth.isCurrent()) {
      this.disconnect();
      this.oauth = this.authorization();
      const previousState = this.status;
      this.status = 'idle';
      this.observation('authorization', { reason: 'grant_changed' }, previousState);
      this.retryAt = 0;
      this.failures = 0;
    }
  }
  async probe(signal: AbortSignal): Promise<'ok' | 'needs auth' | 'error'> {
    try {
      await this.connect(signal);
      return 'ok';
    } catch {
      return this.status === 'needs auth' ? this.status : 'error';
    }
  }
  grantStatus() {
    this.syncGrant();
    return this.oauth?.grantStatus();
  }
  private createTransport(): Transport {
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
    const oauth = this.oauth;
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers },
      fetch: julyHeaders(oauth ? oauth.fetch : this.requestFetch),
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
  private watch(client: Client): void {
    const capabilities = client.getServerCapabilities();
    if (capabilities?.tools?.listChanged)
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        this.changes.tools++;
        this.observation('catalog', { reason: 'catalog_changed' });
        this.warmed = undefined;
        this.onToolsChanged?.();
      });
    if (capabilities?.prompts?.listChanged)
      client.setNotificationHandler(PromptListChangedNotificationSchema, () => {
        this.changes.prompts++;
      });
    if (capabilities?.resources?.listChanged)
      client.setNotificationHandler(ResourceListChangedNotificationSchema, () => {
        this.changes.resources++;
      });
    if (capabilities?.resources?.subscribe)
      client.setNotificationHandler(ResourceUpdatedNotificationSchema, () => {
        this.changes.resources++;
      });
  }
  private observe(client: Client, transport: Transport): void {
    client.onclose = () => {
      if (this.client === client)
        this.failure(new Error('MCP connection closed'), 'transport', {
          reason: 'connection_closed',
        });
    };
    client.onerror = (error) => {
      if (this.client === client && sessionExpired(error, transport)) {
        this.expired.add(client);
        this.changes.tools++;
        this.warmed = undefined;
        this.onToolsChanged?.();
        this.failure(error, 'transport', mcpFailureEvidence(error, true));
        this.retryAt = 0;
      } else if (this.client === client) {
        this.observation('transport', mcpFailureEvidence(error));
      }
    };
  }
  private async connect(signal?: AbortSignal): Promise<Client> {
    signal?.throwIfAborted();
    if (!this.connecting) this.syncGrant();
    if (this.client) return this.client;
    if (!this.connecting) {
      if (this.status === 'needs auth') throw new UnauthorizedError();
      if (this.runtime.now() < this.retryAt) throw new McpBackoff('MCP backoff');
      this.connecting = this.open().finally(() => {
        this.connecting = undefined;
      });
    }
    return abortable(this.connecting, signal);
  }
  private async open(): Promise<Client> {
    const epoch = this.epoch;
    this.observation('connect', { reason: 'connecting' });
    try {
      const client = await this.negotiate();
      const transport = this.transport!;
      if (epoch !== this.epoch) throw new Error('MCP interrupted');
      this.watch(client);
      this.observe(client, transport);
      this.client = client;
      const previousState = this.status;
      this.status = 'ready';
      this.observation('connect', { reason: 'connected' }, previousState);
      this.failures = 0;
      return client;
    } catch (error) {
      if (epoch === this.epoch) this.failure(error);
      throw error;
    }
  }
  private async negotiate(): Promise<Client> {
    const transport = this.createTransport();
    this.transport = transport;
    const july = new JulyClient();
    const modern = await july.discover(transport, this.timeout).catch((error: unknown) => {
      if (!unsupportedDiscovery(error)) throw error;
      return false;
    });
    if (this.transport !== transport) throw new Error('MCP interrupted');
    if (modern) return july;
    let classic: Transport;
    if (transport instanceof StdioClientTransport) classic = reuseStdio(transport);
    else {
      await transport.close();
      classic = this.createTransport();
    }
    this.transport = classic;
    const client = new Client({ name: 'open-voice-harness', version: '0.1.0' });
    await client.connect(classic, this.options());
    return client;
  }
  redact(value: unknown): JsonValue {
    let encoded = JSON.stringify(value);
    for (const secret of this.secrets) encoded = encoded.split(secret).join('[credential]');
    return JSON.parse(this.oauth?.redact(encoded) ?? encoded) as JsonValue;
  }
  private failure(
    error: unknown,
    phase: McpObservation['phase'] = 'connect',
    evidence = mcpFailureEvidence(error),
  ): void {
    const previousState = this.status;
    const unauthorized = authError(error);
    this.status = unauthorized ? 'needs auth' : 'unavailable';
    this.observation(phase, evidence, previousState);
    this.retryAt = this.runtime.now() + Math.min(60000, 1000 * 2 ** this.failures++);
    this.disconnect();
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
    if (!this.connecting) this.syncGrant();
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
      return await this.read(async (client, options) => {
        if (!client.getServerCapabilities()?.tools) return { status: 'unsupported' };
        this.observation('catalog', { reason: 'catalog_requested' });
        const page = await client.listTools(cursor === undefined ? {} : { cursor }, options);
        this.observation('catalog', { reason: 'catalog_received' });
        return page;
      }, signal);
    } catch (error) {
      signal?.throwIfAborted();
      this.observation('catalog', mcpFailureEvidence(error));
      return this.readError(error);
    }
  }
  private async read<T>(
    work: (client: Client, options: RequestOptions) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const client = await this.connect(signal);
    try {
      return await work(client, this.options(signal));
    } catch (error) {
      signal?.throwIfAborted();
      if (this.client === client && authError(error)) this.failure(error, 'authorization');
      throw error;
    }
  }
  private readError(error: unknown): { status: string; reason?: string } {
    if (this.status !== 'ready') return { status: this.status };
    if (error instanceof McpError && !transportErrors.has(error.code))
      return this.redact({ status: 'failed', reason: error.message }) as {
        status: string;
        reason: string;
      };
    return { status: 'unavailable', reason: failureReason(error) };
  }
  async context(input: McpContextInput, signal?: AbortSignal): Promise<JsonValue> {
    try {
      const result = await this.read(
        (client, options) => contextRequest(client, input, options),
        signal,
      );
      return this.redact(result);
    } catch (error) {
      signal?.throwIfAborted();
      return this.readError(error);
    }
  }
  async call(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: DispatchOptions,
  ): Promise<JsonValue> {
    let client: Client | undefined;
    let dispatched = false;
    const attempt = this.attempt(options?.callId);
    const correlation = {
      ...(options?.callId ? { callId: options.callId } : {}),
      ...this.attemptEvidence('tools/call', attempt),
    };
    try {
      client = await this.connect(signal);
      signal?.throwIfAborted();
      const result = await this.dispatch(client, name, input, signal, {
        ...options,
        attempt,
        dispatched: () => {
          dispatched = true;
          this.observation('call', {
            reason: 'dispatch_started',
            delivery: 'unknown',
            ...correlation,
          });
        },
      });
      this.observation('call', {
        reason: 'response_received',
        delivery: 'responded',
        ...correlation,
      });
      return this.redact(result);
    } catch (error) {
      const evidence = this.callEvidence(error, client, signal);
      this.observation('call', {
        ...evidence,
        delivery: dispatched ? 'unknown' : 'not_sent',
        ...correlation,
      });
      signal?.throwIfAborted();
      if (!client) return { status: this.status, delivery: 'not_sent' };
      if (error instanceof McpError && !transportErrors.has(error.code))
        return this.redact({ status: 'failed', reason: error.message });
      if (this.client === client && authError(error)) this.failure(error, 'authorization');
      if (this.status === 'needs auth') return { status: this.status };
      return {
        status: 'unknown',
        reason: this.expired.has(client) ? 'session_expired' : failureReason(error),
      };
    }
  }
  private callEvidence(
    error: unknown,
    client: Client | undefined,
    signal: AbortSignal | undefined,
  ) {
    if (signal?.aborted) {
      const evidence = mcpFailureEvidence(signal.reason);
      return evidence.reason === 'timeout' ? evidence : { reason: 'cancelled' as const };
    }
    return mcpFailureEvidence(error, !!client && this.expired.has(client));
  }
  notSent(callId?: string): void {
    this.observation('call', {
      reason: 'not_sent',
      delivery: 'not_sent',
      ...(callId ? { callId } : {}),
    });
  }
  get transcriptProofEnabled(): boolean {
    return this.source.config.transcript_proof === true;
  }
  get diagnosticContextEnabled(): boolean {
    return this.source.config.diagnostic_context === true;
  }
  /** A new span for one request attempt, only for a server that was explicitly enabled. */
  private attempt(callId: string | undefined): DiagnosticAttempt | undefined {
    return this.diagnosticContextEnabled && callId ? this.diagnostics.attempt(callId) : undefined;
  }
  private attemptEvidence(
    method: NonNullable<McpObservation['method']>,
    attempt?: DiagnosticAttempt,
  ) {
    return attempt ? { method, traceId: attempt.traceId, spanId: attempt.spanId } : {};
  }
  private toolParams(
    name: string,
    input: JsonValue,
    proof?: UserTranscriptProof,
    attempt?: DiagnosticAttempt,
  ) {
    const params = { name, arguments: input as Record<string, JsonValue> };
    const meta: Record<string, JsonValue> = {
      ...(this.transcriptProofEnabled && proof ? { 'ovh/userTranscript': proof } : {}),
      ...attempt?.meta,
    };
    if (this.transcriptProofEnabled && proof) this.runtime.recordTranscriptProof?.(proof);
    return Object.keys(meta).length ? { ...params, _meta: meta } : params;
  }
  private dispatch(
    client: Client,
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: DispatchOptions,
  ) {
    const july = client instanceof JulyClient && client.supportsTasks ? client : undefined;
    const account = options?.dispatching && this.taskAccount();
    const args = options?.dispatching?.(!!july, account) ?? input;
    const params = this.toolParams(name, args, options?.userTranscript, options?.attempt);
    options?.dispatched?.();
    if (july && account) return july.taskRequest('tools/call', params, this.options(signal));
    return client.callTool(params, undefined, this.options(signal));
  }
  taskEndpoint(): string {
    const { transport, url, command, args } = this.source.config;
    return this.runtime.digest.hash(JSON.stringify([transport, url, command, args]));
  }
  taskAccount(): string | undefined {
    this.syncGrant();
    const { env_vars, bearer_token_env_var } = this.source.config;
    const names = bearer_token_env_var ? [bearer_token_env_var] : [...(env_vars ?? [])];
    const environment = this.runtime.environment(names);
    const grant = this.oauth?.taskAccount();
    if (this.oauth && grant === undefined) return;
    if (bearer_token_env_var && !environment[bearer_token_env_var]) return;
    return this.runtime.digest.hash(
      JSON.stringify([
        this.taskEndpoint(),
        grant,
        names.sort().map((name) => [name, environment[name]]),
      ]),
    );
  }
  private async taskRequest(
    method: string,
    params: Record<string, JsonValue>,
    signal: AbortSignal,
    callId?: string,
  ) {
    const attempt = this.attempt(callId);
    const evidence = {
      ...(callId ? { callId } : {}),
      ...this.attemptEvidence(method as 'tasks/get', attempt),
    };
    let dispatched = false;
    try {
      if (this.status === 'needs auth' && this.taskAccount() !== undefined) {
        const previousState = this.status;
        this.status = 'idle';
        this.observation('authorization', { reason: 'grant_changed' }, previousState);
        this.retryAt = 0;
      }
      const reply = await this.read((client, options) => {
        if (!(client instanceof JulyClient) || !client.supportsTasks)
          throw new McpError(ErrorCode.MethodNotFound, 'MCP Tasks unavailable');
        dispatched = true;
        if (attempt)
          this.observation('task', {
            reason: 'dispatch_started',
            delivery: 'unknown',
            ...evidence,
          });
        return client.taskRequest(
          method,
          attempt ? { ...params, _meta: { ...fields(params['_meta']), ...attempt.meta } } : params,
          options,
        );
      }, signal);
      if (attempt)
        this.observation('task', {
          reason: 'response_received',
          delivery: 'responded',
          ...evidence,
        });
      return { status: 'ok' as const, reply };
    } catch (error) {
      if (attempt)
        this.observation('task', {
          ...this.callEvidence(error, this.client, signal),
          delivery: dispatched ? 'unknown' : 'not_sent',
          ...evidence,
        });
      signal.throwIfAborted();
      if (authError(error) || this.status === 'needs auth')
        return { status: 'needs auth' as const };
      if (error instanceof McpError && !transportErrors.has(error.code))
        return {
          status: 'rejected' as const,
          code: error.code,
          message: error.message.replace(`MCP error ${error.code}: `, ''),
        };
      return { status: 'unavailable' as const };
    }
  }
  async repeatTask(
    name: string,
    input: JsonValue,
    signal: AbortSignal,
    proof: UserTranscriptProof,
  ) {
    const params = this.toolParams(name, input, proof);
    const response = await this.taskRequest('tools/call', params, signal, proof.callId);
    return response.status === 'ok'
      ? { ...response, reply: this.redact(response.reply) }
      : response;
  }
  async getTask(taskId: string, signal: AbortSignal, callId?: string) {
    const response = await this.taskRequest('tasks/get', { taskId }, signal, callId);
    if (response.status !== 'ok') return response;
    const parsed = GetTaskResultV2Schema.safeParse(response.reply);
    if (!parsed.success || parsed.data.taskId !== taskId) return { status: 'invalid' as const };
    return { status: 'ok' as const, task: parsed.data };
  }
  async cancelTask(taskId: string, signal: AbortSignal, callId?: string) {
    const response = await this.taskRequest('tasks/cancel', { taskId }, signal, callId);
    if (response.status !== 'ok') return response.status;
    return CancelTaskResultV2Schema.safeParse(response.reply).success ? 'ok' : 'invalid';
  }
  login(signal?: AbortSignal, browserRedirect?: string, waitMs?: number): Promise<McpLogin> {
    if (this.source.config.transport !== 'http' || !this.source.config.oauth)
      return Promise.resolve({ status: 'unavailable' });
    this.loginFlow?.close();
    this.loginFlow = this.authorization();
    return this.loginFlow.login(signal, browserRedirect, waitMs);
  }
  private disconnect(): void {
    this.warmed = undefined;
    this.epoch++;
    this.stderr?.();
    this.stderr = undefined;
    const transport = this.transport;
    this.transport = undefined;
    this.client = undefined;
    if (transport) void transport.close().catch(() => {});
  }
  close(): void {
    this.observation('shutdown', { reason: 'client_closed' });
    this.disconnect();
    this.loginFlow?.close();
  }
}
