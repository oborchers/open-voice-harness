import type {
  JsonValue,
  McpCall,
  McpInvocationOptions,
  ToolInvocation,
  McpRuntime,
  McpTaskPort,
  McpObservation,
  McpReloadedTool,
  ResolvedSources,
} from '@ovh/core/contracts';
import type { Tools } from './registry';
import { McpIdempotencyDiagnostics, type McpRoute as Route } from './mcp-projection';
import { McpResults } from './mcp-limits';
import { McpClient } from './mcp-client';
import { McpRecovery, recoverMcpRoute } from './mcp-recovery';
import { McpValidation } from './mcp-validation';
import { McpRoutes } from './mcp-routes';
import { McpInvoke } from './mcp-invoke';
import { McpOutages } from './mcp-outage';
import { installMcpTools } from './mcp-install';
import type { McpToolsPort } from './mcp-tools-port';

export { qualifiedMcpName } from './mcp-routes';
type CatalogTool = Pick<McpReloadedTool, 'name' | 'qualifiedName'>;

/** No connection on construction. Routing never parses or reverses a provider name. */
export class McpTools implements McpCall {
  private readonly servers = new Map<string, McpClient>();
  private readonly disabled = new Set<string>();
  private readonly disabledCatalogs = new Map<McpClient, CatalogTool[]>();
  private results: McpResults;
  private readonly routes = new Map<string, Route>();
  private readonly invalidated = new Map<string, Route>();
  private recovery: McpRecovery;
  private readonly outages: McpOutages;
  private readonly published = new Set<McpClient>();
  private readonly completeCatalogs = new Set<McpClient>();
  private registry: Tools | undefined;
  private gate: ToolInvocation | undefined;
  private attachmentGate: ToolInvocation | undefined;
  private selected = new Set<string>();
  private readonly validation = new McpValidation();
  private readonly idempotencyDiagnostics = new McpIdempotencyDiagnostics();
  private readonly routeCatalog: McpRoutes;
  private readonly invocation: McpInvoke;
  private readonly port: McpToolsPort;
  constructor(
    sources: ResolvedSources,
    private readonly runtime: McpRuntime,
    private readonly tasks?: McpTaskPort,
    inlineBytes?: number,
  ) {
    this.port = this.toolsPort(this);
    this.routeCatalog = new McpRoutes(this.port);
    this.invocation = new McpInvoke(this.port);
    this.results = new McpResults(() => runtime.nonce(), inlineBytes);
    this.recovery = new McpRecovery(this.discover.bind(this));
    this.outages = new McpOutages(runtime);
    this.syncSources(sources.mcpServers, () => true);
  }
  private toolsPort(owner: McpTools): McpToolsPort {
    return {
      servers: owner.servers,
      routes: owner.routes,
      invalidated: owner.invalidated,
      published: owner.published,
      completeCatalogs: owner.completeCatalogs,
      runtime: owner.runtime,
      tasks: owner.tasks,
      validation: owner.validation,
      idempotencyDiagnostics: owner.idempotencyDiagnostics,
      get results() {
        return owner.results;
      },
      get recovery() {
        return owner.recovery;
      },
      get registry() {
        return owner.registry;
      },
      get gate() {
        return owner.gate;
      },
      get attachmentGate() {
        return owner.attachmentGate;
      },
      available: (name) => owner.available(name),
      list: () => owner.list(),
      discover: (name, signal, cursor, tools) => owner.discover(name, signal, cursor, tools),
      source: (name) => owner.source(name),
      serverFor: (name) => owner.serverFor(name),
      knownRoute: (name) => owner.routeCatalog.knownRoute(name),
      prepare: (name, signal) => owner.routeCatalog.prepare(name, signal),
      execute: (name, input, signal, context) =>
        owner.invocation.execute(name, input, signal, context),
      recoverRoute: (previous, name, signal) => recoverMcpRoute(owner.port, previous, name, signal),
      login: (server, signal) => owner.login(server, signal),
    };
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
        this.outages.forget(name);
        client.changes.tools++;
        this.forget(client);
        // Keep the transport: calls and remote tasks accepted before disable still own it.
      }
    }
  }
  private client(source: ResolvedSources['mcpServers'][number]): McpClient {
    const current = this.servers.get(source.name);
    if (current) return current;
    const added: McpClient = new McpClient(
      { ...source },
      this.runtime,
      () => this.forget(added, added.source.config.transport === 'http'),
      this.outages,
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
    const routes = this.routeCatalog.serverRoutes(server);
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
        this.published.has(server)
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
        ...(this.idempotencyDiagnostics.warnings(server).length
          ? { warnings: this.idempotencyDiagnostics.warnings(server) }
          : {}),
        importedExecutable:
          server.source.source === 'codex' && server.source.config.transport === 'stdio',
      }));
  }
  /** While watched, unreachable servers are checked and their return is reported. */
  watchOutages(returned: (server: string) => void): () => void {
    return this.outages.watch(returned);
  }
  private forget(server: McpClient, recoverable = false): void {
    this.routeCatalog.forget(server, recoverable);
  }
  discover(
    name: string,
    signal?: AbortSignal,
    cursor?: string,
    tools?: string[],
  ): Promise<JsonValue> {
    return this.routeCatalog.discover(name, signal, cursor, tools);
  }
  /** Whether this call only reads, as its server declares. */
  reads(name: string, input: JsonValue): boolean {
    const target =
      name === 'mcp_call' && input && typeof input === 'object' && !Array.isArray(input)
        ? input['name']
        : name;
    return typeof target === 'string' && this.routeCatalog.knownRoute(target)?.readOnly === true;
  }
  reload(name: string, signal: AbortSignal) {
    return this.routeCatalog.reload(name, signal);
  }
  serverFor(name: string): string | undefined {
    return this.routeCatalog.serverFor(name);
  }
  source(name: string): string {
    return this.routeCatalog.source(name);
  }
  displayName(name: string): string | undefined {
    return this.routeCatalog.displayName(name);
  }
  async accepts(name: string, input: JsonValue): Promise<boolean> {
    const route = await this.routeCatalog.prepare(name);
    return route !== undefined && this.validation.get(route)?.(input) === true;
  }
  invoke(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: McpInvocationOptions,
  ): Promise<JsonValue> {
    return this.invocation.invoke(name, input, signal, options);
  }
  /** One page of open MCP tasks of this conversation. */
  openTasks(offset: number): JsonValue {
    return this.tasks
      ? this.results.packWhole(this.tasks.list(offset), 'mcp:tasks')
      : { tasks: [], nextOffset: null };
  }
  /** An MCP task call by its call ID, or one page of a saved result by its result ID. */
  read(id: string, offset: number): JsonValue {
    if (!id.startsWith('call_')) return this.results.page(id, offset);
    if (!this.tasks) throw new Error('MCP tasks are unavailable');
    return this.results.packWhole(this.tasks.detail(id, offset), 'mcp:tasks');
  }
  search(server: string, tool: string, input: JsonValue, signal: AbortSignal): Promise<JsonValue> {
    return this.invocation.search(server, tool, input, signal);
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
    installMcpTools(tools, this.port);
  }
  close(): void {
    this.servers.forEach((server) => {
      this.forget(server);
      server.close();
    });
    this.results.close();
  }
  retainResults(): (replacement: McpTools) => void {
    const results = this.results;
    const saved = new McpResults(() => this.runtime.nonce());
    saved.adopt(results);
    return (replacement) => replacement.results.adopt(saved);
  }
}
