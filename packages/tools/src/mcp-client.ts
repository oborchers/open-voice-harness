import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type {
  JsonValue,
  McpContextInput,
  McpRuntime,
  McpObservation,
  McpSource,
} from '@ovh/core/contracts';
import {
  abortable,
  answered,
  authError,
  sessionExpired,
  McpSessionRejected,
  unsupportedDiscovery,
  McpBackoff,
  type CallScope,
  type DispatchOptions,
} from './mcp-client-support';
import { type McpCallPort, type McpTaskPort } from './mcp-client-port';
import { mcpFailureEvidence } from './mcp-observation';
import { mcpMessageBytes } from './mcp-limits';
import { McpOAuth, type McpLogin } from './mcp-oauth';
import { JulyClient, reuseStdio } from './mcp-july';
import { McpTransport } from './mcp-transport';
import { McpCatalog } from './mcp-catalog';
import { McpCall } from './mcp-call';
import { McpTaskClient } from './mcp-task-client';
import { McpOutages, McpUnreachable, unreachableResult } from './mcp-outage';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';

export class McpClient {
  private client: Client | undefined;
  private readonly expired = new WeakSet<Client>();
  private transport: Transport | undefined;
  private connecting: Promise<Client> | undefined;
  private epoch = 0;
  private retryAt = 0;
  private failures = 0;
  private oauth: McpOAuth | undefined;
  private loginFlow: McpOAuth | undefined;
  private readonly requestFetch: McpRuntime['fetch'];
  private readonly timeout: number;
  private readonly transportFactory: McpTransport;
  private readonly catalog: McpCatalog;
  private readonly calls: McpCall;
  private readonly tasks: McpTaskClient;
  readonly changes: McpCatalog['changes'];
  status = 'idle';
  /** What the server says about itself, as of the last connection. External text. */
  about: string | undefined;
  constructor(
    readonly source: McpSource,
    private readonly runtime: McpRuntime,
    private readonly onToolsChanged?: () => void,
    private readonly outages = new McpOutages(runtime),
  ) {
    this.timeout = source.config.timeout_ms ?? 1800000;
    this.requestFetch = (input, init) =>
      runtime.fetch(input, init, {
        maxBytes: mcpMessageBytes,
        timeoutMs: this.timeout,
      });
    const port = this.connectionPort(this);
    this.transportFactory = new McpTransport(source, runtime, this.requestFetch, port.observation);
    this.catalog = new McpCatalog(port, onToolsChanged);
    this.changes = this.catalog.changes;
    this.calls = new McpCall(port, () => this.tasks.taskAccount());
    this.tasks = new McpTaskClient(port, this.calls);
  }
  private connectionPort(owner: McpClient): McpCallPort & McpTaskPort {
    // Accessors keep all collaborators on the current connection and authorization state.
    return {
      source: owner.source,
      runtime: owner.runtime,
      get client() {
        return owner.client;
      },
      get connecting() {
        return owner.connecting;
      },
      get oauth() {
        return owner.oauth;
      },
      get status() {
        return owner.status;
      },
      set status(value) {
        owner.status = value;
      },
      set retryAt(value: number) {
        owner.retryAt = value;
      },
      expired: owner.expired,
      syncGrant: () => owner.syncGrant(),
      connect: (signal) => owner.connect(signal),
      lost: () => owner.lost(),
      reached: () => owner.reached(),
      unreachable: () => owner.unreachable(),
      options: (signal) => owner.options(signal),
      read: (work, signal) => owner.read(work, signal),
      observation: (phase, evidence, previousState) =>
        owner.observation(phase, evidence, previousState),
      failure: (error, phase) => owner.failure(error, phase),
      redact: (value) => owner.redact(value),
    };
  }
  private observation(
    phase: McpObservation['phase'],
    evidence: Omit<McpObservation, 'server' | 'transport' | 'previousState' | 'state' | 'phase'>,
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
      // A reconnect would end the requests in flight. A renewal of the same sign-in needs none.
      // That holds during an outage too, which keeps the connection for requests on their way.
      if (this.client && this.oauth.adoptRenewal()) {
        this.observation('authorization', { reason: 'grant_changed' });
        return;
      }
      const account = this.oauth.taskAccount();
      this.disconnect();
      this.oauth = this.authorization();
      const previousState = this.status;
      this.status = 'idle';
      this.observation('authorization', { reason: 'grant_changed' }, previousState);
      this.retryAt = 0;
      this.failures = 0;
      // Another account may see other tools. A renewed token of the same account does not.
      if (this.oauth.taskAccount() !== account) this.onToolsChanged?.();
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
        const previousState = this.status;
        // Not an outage: the next request opens a new session without waiting.
        this.status = 'idle';
        this.observation('transport', mcpFailureEvidence(error, true), previousState);
        // Keep the catalog callable and let pending POSTs settle before reconnecting.
        if (!(error instanceof McpSessionRejected)) this.disconnect();
        this.retryAt = 0;
      } else if (this.client === client && !this.expired.has(client)) {
        this.observation('transport', mcpFailureEvidence(error));
      }
    };
  }
  private async connect(signal?: AbortSignal): Promise<Client> {
    signal?.throwIfAborted();
    if (!this.connecting) this.syncGrant();
    if (this.outages.held(this.source.name)) throw new McpBackoff('MCP server unreachable');
    if (this.client && this.expired.has(this.client)) this.disconnect();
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
      this.catalog.watch(client);
      this.observe(client, transport);
      this.client = client;
      this.about = this.selfDescription(client);
      const previousState = this.status;
      this.status = 'ready';
      this.observation('connect', { reason: 'connected' }, previousState);
      this.failures = 0;
      this.outages.reached(this.source.name);
      return client;
    } catch (error) {
      if (epoch === this.epoch) this.failure(error);
      throw error;
    }
  }
  private selfDescription(client: Client): string | undefined {
    const info = client.getServerVersion() as
      { description?: unknown; title?: unknown } | undefined;
    const text = [client.getInstructions(), info?.description, info?.title].find(
      (value) => typeof value === 'string' && value.trim(),
    );
    return typeof text === 'string' ? (this.redact(text) as string) : undefined;
  }
  private async negotiate(): Promise<Client> {
    const transport = this.transportFactory.create(this.oauth);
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
      classic = this.transportFactory.create(this.oauth);
    }
    this.transport = classic;
    const client = new Client({ name: 'open-voice-harness', version: '0.1.0' });
    await client.connect(classic, this.options());
    return client;
  }
  redact(value: unknown): JsonValue {
    let encoded = JSON.stringify(value);
    for (const secret of this.transportFactory.secrets)
      encoded = encoded.split(secret).join('[credential]');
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
    // An unreachable server has its own short pause, so its return is noticed quickly.
    if (error instanceof McpUnreachable) this.lost();
    else this.retryAt = this.runtime.now() + Math.min(60000, 1000 * 2 ** this.failures++);
    this.disconnect();
  }
  /**
   * A refused POST keeps the connection: requests already on their way can still be answered,
   * and a returned server rejects an old session itself.
   */
  private lost(): void {
    this.status = 'unavailable';
    this.outages.lost(this.source.name, () => this.recheck());
  }
  private reached(): void {
    if (!this.outages.down(this.source.name)) return;
    if (this.client && !this.expired.has(this.client)) this.status = 'ready';
    this.outages.reached(this.source.name);
  }
  unreachable() {
    return this.outages.down(this.source.name) ? unreachableResult(this.source.name) : undefined;
  }
  /** A refused server whose connection is kept, or one not to be tried again yet. */
  get awaitingReturn(): boolean {
    const { name } = this.source;
    return this.outages.down(name) && (!!this.client || this.outages.held(name));
  }
  /** Asks the server for a sign of life. Nothing the user asked for is sent. */
  private async recheck(): Promise<void> {
    try {
      const client = await this.connect();
      const options = { timeout: 5000 };
      if (client instanceof JulyClient)
        await client.request({ method: 'server/discover' }, ResultSchema, options);
      else await client.ping(options);
    } catch (error) {
      if (!answered(error)) return;
    }
    this.reached();
  }
  private async read<T>(
    work: (client: Client, options: RequestOptions) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const client = await this.connect(signal);
    try {
      const result = await work(client, this.options(signal));
      this.reached();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof McpUnreachable) this.lost();
      if (this.client === client && authError(error)) this.failure(error, 'authorization');
      throw error;
    }
  }
  context(input: McpContextInput, signal?: AbortSignal): Promise<JsonValue> {
    return this.catalog.context(input, signal);
  }
  discover(cursor?: string, signal?: AbortSignal) {
    return this.catalog.discover(cursor, signal);
  }
  freshCatalog(signal: AbortSignal) {
    return this.catalog.freshCatalog(signal);
  }
  call(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: DispatchOptions,
  ): Promise<JsonValue> {
    return this.calls.call(name, input, signal, options);
  }
  notSent(callId?: string): void {
    this.calls.notSent(callId);
  }
  taskEndpoint(): string {
    return this.tasks.taskEndpoint();
  }
  taskAccount(): string | undefined {
    return this.tasks.taskAccount();
  }
  repeatTask(
    name: string,
    input: JsonValue,
    signal: AbortSignal,
    callId: string,
    conversationId?: string,
  ) {
    return this.tasks.repeatTask(name, input, signal, callId, conversationId);
  }
  getTask(taskId: string, signal: AbortSignal, scope?: CallScope) {
    return this.tasks.getTask(taskId, signal, scope);
  }
  cancelTask(taskId: string, signal: AbortSignal, scope?: CallScope) {
    return this.tasks.cancelTask(taskId, signal, scope);
  }
  login(signal?: AbortSignal, browserRedirect?: string, waitMs?: number): Promise<McpLogin> {
    if (this.source.config.transport !== 'http' || !this.source.config.oauth)
      return Promise.resolve({ status: 'unavailable' });
    this.loginFlow?.close();
    this.loginFlow = this.authorization();
    return this.loginFlow.login(signal, browserRedirect, waitMs);
  }
  private disconnect(): void {
    this.epoch++;
    this.transportFactory.flush();
    const transport = this.transport;
    this.transport = undefined;
    this.client = undefined;
    if (transport) void transport.close().catch(() => {});
  }
  close(): void {
    this.outages.forget(this.source.name);
    this.observation('shutdown', { reason: 'client_closed' });
    this.disconnect();
    this.loginFlow?.close();
  }
}
