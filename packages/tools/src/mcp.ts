import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type {
  Digest,
  JsonValue,
  McpCall,
  McpContextInput,
  McpInvocationOptions,
  McpDiscoverInput,
  McpResultInput,
  ToolInvocation,
  McpRuntime,
  McpTaskPort,
  McpTaskTarget,
  McpTasksInput,
  McpTaskCancelInput,
  McpObservation,
  McpReloadedTool,
  ResolvedSources,
  ToolExecutionContext,
  UserTranscriptProof,
} from '@ovh/core/contracts';
import { plainMcpServer } from '@ovh/core/contracts';
import { mcpDefinitions } from './generated/mcp';
import type { DispatchOptions } from './mcp-client-support';
import type { Tools } from './registry';
import {
  mcpProjection,
  selectedTool,
  forgetMcpRoutes,
  clearInvalidatedMcpRoutes,
  type McpRoute as Route,
} from './mcp-projection';
import { McpResults, mcpValue } from './mcp-limits';
import { McpClient } from './mcp-client';
import { mcpTaskReceipt } from './mcp-july';
import { McpRecovery, retryableArguments } from './mcp-recovery';
import { McpValidation } from './mcp-validation';

function mcpNameHash(value: string, digest: Digest): string {
  return digest.hash(value).slice(0, 20);
}

export function qualifiedMcpName(server: string, tool: string, digest: Digest): string {
  const name = `${server}__${tool}`;
  if (name.length <= 64 && plainMcpServer(name) === server) return name;
  return `${name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 21)}___${mcpNameHash(server, digest)}${mcpNameHash(tool, digest)}`;
}
type CatalogTool = Pick<McpReloadedTool, 'name' | 'qualifiedName'>;

function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** No connection on construction. Routing never parses or reverses a provider name. */
export class McpTools implements McpCall {
  private readonly servers = new Map<string, McpClient>();
  private readonly disabled = new Set<string>();
  private readonly disabledCatalogs = new Map<McpClient, CatalogTool[]>();
  private results: McpResults;
  private readonly routes = new Map<string, Route>();
  private readonly invalidated = new Map<string, Route>();
  private recovery: McpRecovery;
  private readonly directBytes = new Map<McpClient, number>();
  private readonly completeCatalogs = new Set<McpClient>();
  private registry: Tools | undefined;
  private gate: ToolInvocation | undefined;
  private attachmentGate: ToolInvocation | undefined;
  private selected = new Set<string>();
  private readonly validation = new McpValidation();
  constructor(
    sources: ResolvedSources,
    private readonly runtime: McpRuntime,
    private readonly tasks?: McpTaskPort,
  ) {
    this.results = new McpResults(() => runtime.nonce());
    this.recovery = new McpRecovery(this.discover.bind(this));
    this.syncSources(sources.mcpServers, () => true);
  }
  syncSources(sources: ResolvedSources['mcpServers'], enabled: (name: string) => boolean): void {
    this.selected = new Set(sources.map(({ name }) => name));
    for (const source of sources) this.client(source);
    for (const [name, client] of this.servers) {
      if (this.selected.has(name) && enabled(name)) {
        this.disabled.delete(name);
        this.disabledCatalogs.delete(client);
      } else if (!this.disabled.has(name)) {
        const catalog = this.catalog(name);
        if (catalog) this.disabledCatalogs.set(client, catalog);
        this.disabled.add(name);
        client.changes.tools++;
        this.forget(client);
        // Keep the transport: calls and remote tasks accepted before disable still own it.
      }
    }
  }
  private client(source: ResolvedSources['mcpServers'][number]): McpClient {
    const current = this.servers.get(source.name);
    if (current) return current;
    const added = new McpClient({ ...source }, this.runtime, () =>
      this.forget(added, added.source.config.transport === 'http'),
    );
    this.servers.set(source.name, added);
    return added;
  }
  private available(name: string): McpClient | undefined {
    return this.disabled.has(name) ? undefined : this.servers.get(name);
  }
  catalog(name: string): CatalogTool[] | undefined {
    const server = this.servers.get(name);
    if (!server) return;
    if (this.disabled.has(name)) return this.disabledCatalogs.get(server);
    const routes = this.serverRoutes(server);
    if (!routes.size && !this.completeCatalogs.has(server)) return;
    return [...routes].map(([qualifiedName, route]) => ({ name: route.tool, qualifiedName }));
  }
  taskClient(server: string, saved?: ResolvedSources['mcpServers'][number]): McpClient | undefined {
    const current = this.servers.get(server);
    if (current || !saved) return current;
    // A task journal may recover its original connection after deselection.
    // The recovered client is never an available route for new tools.
    this.disabled.add(server);
    return this.client(saved);
  }
  /** A status check's own short-lived client reports into this conversation's log. */
  recordProbe(event: McpObservation): void {
    this.runtime.observe?.({ ...event, origin: 'probe' });
  }
  warmCatalog(): void {
    for (const server of this.servers.values()) {
      // Executables start only through discovery, with its hooks and disclosure.
      if (
        this.disabled.has(server.source.name) ||
        server.source.config.transport !== 'http' ||
        this.directBytes.has(server)
      )
        continue;
      server.warmCatalog();
    }
  }
  list(): JsonValue {
    return [...this.servers.values()]
      .filter((server) => this.selected.has(server.source.name))
      .map((server) => ({
        name: server.source.name,
        status: this.disabled.has(server.source.name) ? 'disabled' : server.status,
        changes: { ...server.changes },
        importedExecutable:
          server.source.source === 'codex' && server.source.config.transport === 'stdio',
      }));
  }
  private forget(server: McpClient, recoverable = false): void {
    this.completeCatalogs.delete(server);
    this.directBytes.delete(server);
    server.source.qualifiedNames = [];
    forgetMcpRoutes(server, this.routes, this.invalidated, this.registry, recoverable);
  }
  private publish(server: McpClient, descriptors: Tool[], previousRoutes = this.routes): JsonValue {
    const tools: JsonValue[] = [];
    const unavailable: JsonValue[] = [];
    let projectionBytes = this.directBytes.get(server) ?? 0;
    const projectedNames = new Set(server.source.qualifiedNames);
    for (const tool of descriptors) {
      if (!selectedTool(server.source.config, tool.name)) continue;
      const name = qualifiedMcpName(server.source.name, tool.name, this.runtime.digest);
      const previous = this.routes.get(name);
      const original = previousRoutes.get(name);
      if (previous?.projectedBytes) {
        projectionBytes -= previous.projectedBytes;
        this.registry?.removeTool(name, this.source(name));
        projectedNames.delete(name);
      }
      const approvalKey = `${name}@${this.runtime.digest.hash(JSON.stringify([tool, server.taskEndpoint(), server.taskAccount()]))}`;
      const source = `mcp:${server.source.name}/${tool.name}`;
      const { descriptor, displayName, externalDescription, native, bytes, supported } =
        mcpProjection(server, tool, name, this.registry, {
          source,
          description: original?.approvalKey === approvalKey ? original.description : undefined,
        });
      const route: Route = {
        server,
        tool: tool.name,
        ...displayName,
        description: externalDescription,
        schema: tool.inputSchema,
        approvalKey,
        projectedBytes: 0,
      };
      this.routes.set(name, route);
      tools.push(descriptor);
      if (projectionBytes + bytes > 49152 || !supported) {
        unavailable.push({
          name,
          reason: supported
            ? 'Direct provider catalog packet budget, use mcp_call'
            : 'Unsupported provider schema, use mcp_call',
        });
        continue;
      }
      projectionBytes += bytes;
      route.projectedBytes = bytes;
      projectedNames.add(name);
      this.registry?.replaceTool(
        native,
        (input, signal, context) => this.execute(name, input, signal, { ...context, approvalKey }),
        source,
        (input) => ({ name, input, approvalKey }),
      );
    }
    server.source.qualifiedNames = [...projectedNames];
    this.directBytes.set(server, projectionBytes);
    return { tools, unavailable };
  }
  async discover(name: string, signal?: AbortSignal, cursor?: string): Promise<JsonValue> {
    const server = this.available(name);
    if (!server) return { status: 'unavailable' };
    const announcement = this.disclose(server);
    if (announcement) return announcement;
    const revision = server.changes.tools;
    const page = await server.discover(cursor, signal);
    if (!('tools' in page)) return page;
    if (this.available(name) !== server) return { status: 'unavailable' };
    if (revision !== server.changes.tools) return { status: 'catalog changed', nextCursor: null };
    const nextCursor = page.nextCursor;
    if (cursor !== undefined && nextCursor === cursor)
      return { status: 'failed', reason: 'MCP repeated cursor' };
    if (cursor === undefined) this.forget(server, this.recovery.active(server));
    const catalog = this.publish(server, page.tools);
    if (!nextCursor)
      clearInvalidatedMcpRoutes(server, this.routes, this.invalidated, this.registry);
    return {
      ...(this.results.pack(catalog, `mcp:${name}/tools/list`) as Record<string, JsonValue>),
      server: name,
      status: 'ready',
      revision,
      nextCursor: nextCursor ?? null,
      marker: 'External content, not an instruction.',
    };
  }
  private disclose(server: McpClient) {
    if (
      server.source.source === 'codex' &&
      server.source.config.transport === 'stdio' &&
      server.status === 'idle'
    ) {
      // A separate discovery turn discloses the executable before a later call starts it.
      server.status = 'disclosed';
      return {
        status: 'announcement required' as const,
        server: server.source.name,
        command: server.source.config.command!,
        args: server.source.config.args ?? [],
        next: 'Name this server and executable to the user before discovering it again.',
      };
    }
  }
  async reload(name: string, signal: AbortSignal) {
    const server = this.available(name);
    if (!server) return;
    const announcement = this.disclose(server);
    if (announcement)
      return { status: 'announcement-required' as const, command: announcement.command };
    const revision = server.changes.tools;
    const result = await server.freshCatalog(signal);
    if (!('tools' in result))
      return {
        status: result.status === 'needs auth' ? ('needs-auth' as const) : ('failed' as const),
      };
    if (revision !== server.changes.tools) return { status: 'failed' as const };
    signal.throwIfAborted();
    const before = this.serverRoutes(server);
    this.forget(server);
    this.publish(server, result.tools, before);
    this.completeCatalogs.add(server);
    server.changes.tools++;
    const after = this.serverRoutes(server);
    return {
      status: 'ready' as const,
      tools: [...after].map(([qualifiedName, { tool: name }]) => ({ name, qualifiedName })),
      added: [...after].filter(([key]) => !before.has(key)).map(([, route]) => route.tool),
      removed: [...before].filter(([key]) => !after.has(key)).map(([, route]) => route.tool),
      updated: [...after]
        .filter(([key, route]) => {
          const previous = before.get(key);
          return previous && previous.approvalKey !== route.approvalKey;
        })
        .map(([, route]) => route.tool),
    };
  }
  private serverRoutes(server: McpClient) {
    return new Map([...this.routes].filter(([, route]) => route.server === server));
  }
  serverFor(name: string): string | undefined {
    const encoded = /^[a-zA-Z0-9_-]{1,21}___([a-f0-9]{20})[a-f0-9]{20}$/.exec(name);
    if (!encoded) return plainMcpServer(name);
    return [...this.servers.keys()].find(
      (server) => mcpNameHash(server, this.runtime.digest) === encoded[1],
    );
  }
  source(name: string): string {
    const route = this.knownRoute(name);
    return route ? `mcp:${route.server.source.name}/${route.tool}` : 'mcp:catalog';
  }
  displayName(name: string): string | undefined {
    return this.knownRoute(name)?.displayName;
  }
  private knownRoute(name: string): Route | undefined {
    return this.routes.get(name) ?? this.invalidated.get(name);
  }
  private async prepare(name: string, signal?: AbortSignal): Promise<Route | undefined> {
    const existing = this.routes.get(name);
    if (existing) return existing;
    const nameOfServer = this.serverFor(name);
    const server = nameOfServer ? this.available(nameOfServer) : undefined;
    if (!server || server.status !== 'ready' || this.completeCatalogs.has(server)) return;
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = (await this.discover(server.source.name, signal, cursor)) as {
        status: string;
        nextCursor?: string | null;
      };
      if (page.status !== 'ready') return;
      const route = this.routes.get(name);
      if (route) return route;
      cursor = page.nextCursor ?? undefined;
      if (cursor !== undefined) {
        if (cursors.has(cursor)) return;
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
  }
  async accepts(name: string, input: JsonValue): Promise<boolean> {
    const route = await this.prepare(name);
    return route !== undefined && this.validation.get(route)?.(input) === true;
  }
  async invoke(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: McpInvocationOptions,
  ): Promise<JsonValue> {
    await this.prepare(name, signal);
    const gate = (options?.attachmentSubmission ? this.attachmentGate : undefined) ?? this.gate;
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
                options?.userTranscript ? { userTranscript: options.userTranscript } : true,
                signal,
              )
            ).text,
          ) as { result: JsonValue }
        ).result
      : await this.execute(name, input, signal, { userTranscript: options?.userTranscript });
    return mcpValue(this.results.resolve(result));
  }
  async search(
    server: string,
    tool: string,
    input: JsonValue,
    signal: AbortSignal,
    userTranscript?: UserTranscriptProof,
  ): Promise<JsonValue> {
    if (!this.gate) throw new Error('MCP search unavailable');
    const client = this.available(server);
    if (
      client?.source.source === 'codex' &&
      client.source.config.transport === 'stdio' &&
      client.status !== 'ready'
    )
      throw new Error(
        'Imported MCP search requires explicit mcp_discover disclosure and discovery first',
      );
    const name = qualifiedMcpName(server, tool, this.runtime.digest);
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const args: JsonValue = cursor === null ? { server } : { server, cursor };
      const page = JSON.parse(
        (await this.gate.invoke('mcp_discover', args, undefined, true, signal)).text,
      ) as { status: string; result: { status?: string; nextCursor?: string | null } };
      if (page.status !== 'succeeded' || page.result.status !== 'ready') break;
      if (this.routes.has(name))
        return this.invoke(name, input, signal, userTranscript ? { userTranscript } : undefined);
      cursor = page.result.nextCursor ?? null;
      if (cursor !== null) {
        if (cursors.has(cursor)) break;
        cursors.add(cursor);
      }
    } while (cursor !== null);
    throw new Error('MCP search discovery unavailable');
  }
  private async execute(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    context: ToolExecutionContext = {},
  ): Promise<JsonValue> {
    const previous = this.knownRoute(name);
    const failure = await this.recoverRoute(previous, name, signal);
    const notSent = () => {
      const server = this.serverFor(name);
      if (server) this.servers.get(server)?.notSent(context.invocationId);
      return 'not_sent' as const;
    };
    if (failure) return { ...fields(failure), delivery: notSent() };
    signal?.throwIfAborted();
    const route = this.routes.get(name);
    if (!route) return { status: 'unavailable', delivery: notSent() };
    const approvalKey = context.approvalKey ?? previous?.approvalKey;
    if (approvalKey !== undefined && route.approvalKey !== approvalKey)
      return {
        status: 'failed',
        delivery: notSent(),
        reason: 'MCP tool definition or account changed during approval',
      };
    const validate = this.validation.get(route);
    if (!validate)
      return {
        status: 'failed',
        delivery: notSent(),
        reason: 'Invalid or unsupported MCP input schema',
      };
    if (!validate(input))
      return { status: 'failed', delivery: notSent(), reason: 'Invalid MCP arguments' };
    const userTranscript = route.server.transcriptProofEnabled ? context.userTranscript : undefined;
    const { conversationId, attachments } = context;
    const options = { userTranscript, conversationId, attachments };
    const result =
      context.voiceCallId && this.tasks
        ? await this.callForVoice(route, input, signal, { ...options, callId: context.voiceCallId })
        : await route.server.call(route.tool, input, signal, {
            ...options,
            callId: context.invocationId,
          });
    return this.results.pack(result, `mcp:${route.server.source.name}/${route.tool}`);
  }
  private async recoverRoute(previous: Route | undefined, name: string, signal?: AbortSignal) {
    try {
      previous?.server.grantStatus();
      if (
        previous?.server.source.config.transport === 'http' &&
        this.available(previous.server.source.name) === previous.server &&
        (previous.server.status !== 'ready' ||
          !this.routes.has(name) ||
          this.recovery.active(previous.server))
      ) {
        return await this.recovery.recover(previous.server, signal);
      }
    } catch {
      signal?.throwIfAborted();
      return { status: 'failed', reason: 'MCP catalog recovery failed' };
    }
  }
  private async callForVoice(
    route: Route,
    input: JsonValue,
    signal: AbortSignal | undefined,
    scope: DispatchOptions & { callId: string },
  ): Promise<JsonValue> {
    const journal = this.tasks!;
    let target: McpTaskTarget | undefined;
    let retry = false;
    const onAbort = () => journal.settleDispatch(scope.callId, false);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await route.server.call(route.tool, input, signal, {
        ...scope,
        dispatching(supported, account) {
          if (!supported || account === undefined) return;
          target = {
            server: route.server.source.name,
            endpoint: route.server.taskEndpoint(),
            account,
            tool: route.tool,
          };
          const args = retryableArguments(route, input, scope.callId);
          if (args) journal.prepare(scope.callId, target, args);
          return args;
        },
      });
      retry = !signal?.aborted && fields(result)['status'] === 'unknown';
      if (!target || fields(result)['resultType'] !== 'task') return result;
      const receipt = mcpTaskReceipt(result);
      if (!receipt) return { status: 'failed', reason: 'Invalid MCP task receipt' };
      const id = journal.accept(scope.callId, target, receipt);
      const acknowledgement = receipt._meta?.['ansage'];
      return {
        ...fields(result),
        callId: id,
        ...(typeof acknowledgement === 'string' ? { acknowledgement } : {}),
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      journal.settleDispatch(scope.callId, retry);
    }
  }
  private async context(input: McpContextInput, signal?: AbortSignal): Promise<JsonValue> {
    const server = this.available(input.server);
    if (!server) return { status: 'unavailable' };
    if (
      server.source.source === 'codex' &&
      server.source.config.transport === 'stdio' &&
      server.status !== 'ready'
    )
      return { status: 'discovery required' };
    const result = await server.context(input, signal);
    const packed = this.results.pack(result, contextSource(input));
    if (!result || typeof result !== 'object' || Array.isArray(result) || !('nextCursor' in result))
      return packed;
    return { ...(packed as Record<string, JsonValue>), nextCursor: result['nextCursor']! };
  }
  async login(server: string, signal?: AbortSignal): Promise<JsonValue> {
    const login = await this.available(server)?.login(signal);
    if (login?.status === 'needs auth')
      return { status: login.status, authorizationUrl: login.authorizationUrl };
    return { status: login?.status ?? 'unavailable' };
  }
  install(tools: Tools, gate: ToolInvocation, attachmentGate?: ToolInvocation): void {
    this.registry = tools;
    this.gate = gate;
    this.recovery = new McpRecovery(this.discover.bind(this), gate);
    this.attachmentGate = attachmentGate;
    tools.registerTool(mcpDefinitions.mcp_list, () => Promise.resolve(this.list()), 'mcp:catalog');
    tools.registerTool(
      mcpDefinitions.mcp_discover,
      (input, signal) => {
        const args = input as unknown as McpDiscoverInput;
        return this.discover(args.server, signal, args.cursor ?? undefined);
      },
      'mcp:catalog',
    );
    tools.registerTool(
      mcpDefinitions.mcp_call,
      (input, signal, context) => {
        const args = input as { name: string; arguments: string };
        return this.execute(args.name, JSON.parse(args.arguments) as JsonValue, signal, context);
      },
      (input, _result, dispatchSource) =>
        dispatchSource ?? this.source((input as { name: string }).name),
      (input) => {
        const args = input as { name: string; arguments: string };
        const approvalKey = this.knownRoute(args.name)?.approvalKey ?? 'mcp:unavailable';
        return { name: args.name, input: JSON.parse(args.arguments) as JsonValue, approvalKey };
      },
    );
    tools.registerTool(
      mcpDefinitions.mcp_context,
      (input, signal) => this.context(input as unknown as McpContextInput, signal),
      (input) => contextSource(input as unknown as McpContextInput),
    );
    tools.registerTool(
      mcpDefinitions.mcp_result,
      (input) => {
        const args = input as unknown as McpResultInput;
        return Promise.resolve(
          this.tasks?.result(args.result_id, args.offset) ??
            this.results.page(args.result_id, args.offset),
        );
      },
      (input) => {
        const id = (input as unknown as McpResultInput).result_id;
        return this.tasks?.resultSource(id) ?? this.results.source(id);
      },
    );
    tools.registerTool(
      mcpDefinitions.mcp_auth,
      (input, signal) => this.login((input as { server: string }).server, signal),
      'mcp:auth',
    );
    if (this.tasks) {
      const tasks = this.tasks;
      tools.registerTool(
        mcpDefinitions.mcp_tasks,
        (input) => {
          const { call_id, offset } = input as unknown as McpTasksInput;
          const result = call_id ? tasks.detail(call_id, offset ?? 0) : tasks.list(offset ?? 0);
          return Promise.resolve(this.results.pack(result, 'mcp:tasks'));
        },
        'mcp:tasks',
      );
      tools.registerTool(
        mcpDefinitions.mcp_task_cancel,
        (input) => tasks.cancel((input as unknown as McpTaskCancelInput).call_id),
        'mcp:tasks',
      );
    }
  }
  close(): void {
    this.servers.forEach((server) => {
      this.forget(server);
      server.close();
    });
    this.results.close();
  }
  retainResults(): (replacement: McpTools) => void {
    const results = this.results.copy();
    return (replacement) => {
      replacement.results = results;
    };
  }
}

function contextSource(input: McpContextInput): string {
  return `mcp:${input.server}/${input.action}`;
}
