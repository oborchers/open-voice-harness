import type {
  JsonValue,
  McpCall,
  McpDiscoverInput,
  McpInvocationOptions,
  ToolExecutionContext,
  ToolInvocation,
  McpRuntime,
  McpTaskPort,
  McpObservation,
  McpReloadedTool,
  ResolvedSources,
  Fetched,
} from '@ovh/core/contracts';
import type { Tools } from './registry';
import { McpIdempotencyDiagnostics, type McpRoute as Route } from './mcp-projection';
import { McpResults } from './mcp-limits';
import { McpClient } from './mcp-client';
import { McpRecovery, recoverMcpRoute } from './mcp-recovery';
import { McpValidation } from './mcp-validation';
import { McpRoutes } from './mcp-routes';
import { McpUndeclared } from './mcp-undeclared';
import { McpInvoke } from './mcp-invoke';
import { McpSearch, type McpLoader, type McpOffer, type McpSkills } from './mcp-search';
import { McpOutages } from './mcp-outage';
import { installMcpTools } from './mcp-install';
import type { McpToolsPort } from './mcp-tools-port';

export { qualifiedMcpName } from './mcp-routes';
export type { McpLoader, McpOffer } from './mcp-search';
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
  private readonly completeCatalogs = new Set<McpClient>();
  private registry: Tools | undefined;
  private gate: ToolInvocation | undefined;
  private attachmentGate: ToolInvocation | undefined;
  private selected = new Set<string>();
  private stale: ((server: string) => void) | undefined;
  private readonly validation = new McpValidation();
  private readonly idempotencyDiagnostics = new McpIdempotencyDiagnostics();
  private readonly routeCatalog: McpRoutes;
  private readonly leftOut: McpUndeclared;
  private readonly finder: McpSearch;
  private readonly invocation: McpInvoke;
  private readonly port: McpToolsPort;
  constructor(
    sources: ResolvedSources,
    private readonly runtime: McpRuntime,
    private readonly tasks?: McpTaskPort,
  ) {
    this.port = this.toolsPort(this);
    this.routeCatalog = new McpRoutes(this.port);
    this.leftOut = new McpUndeclared(this.port);
    this.invocation = new McpInvoke(this.port);
    this.finder = new McpSearch(this.port, this.routeCatalog);
    this.results = new McpResults(() => runtime.nonce());
    this.recovery = new McpRecovery(this.discover.bind(this));
    this.outages = new McpOutages(runtime);
    this.syncSources(sources.mcpServers, () => true);
  }
  private toolsPort(owner: McpTools): McpToolsPort {
    return {
      servers: owner.servers,
      routes: owner.routes,
      invalidated: owner.invalidated,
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
      unloaded: () => owner.unloaded(),
      discover: (input, signal, context) => owner.discover(input, signal, context),
      source: (name) => owner.source(name),
      serverFor: (name) => owner.serverFor(name),
      knownRoute: (name) => owner.routeCatalog.knownRoute(name),
      complete: (name, signal) => owner.routeCatalog.complete(name, signal),
      execute: (name, input, signal, context) =>
        owner.invocation.execute(name, input, signal, context),
      recoverRoute: (previous, name, signal) => recoverMcpRoute(owner.port, previous, name, signal),
      login: (server, signal) => owner.login(server, signal),
    };
  }
  syncSources(sources: ResolvedSources['mcpServers'], enabled: (name: string) => boolean): void {
    this.selected = new Set(sources.map(({ name }) => name));
    const added = new Set(sources.filter(({ name }) => !this.servers.has(name)));
    for (const source of sources) this.client(source);
    for (const [name, client] of this.servers) {
      if (this.selected.has(name) && enabled(name)) {
        const returned = this.disabled.delete(name);
        this.disabledCatalogs.delete(client);
        if (returned || [...added].some((source) => source.name === name)) this.stale?.(name);
      } else if (!this.disabled.has(name)) {
        const catalog = this.catalog(name);
        if (catalog) this.disabledCatalogs.set(client, catalog);
        this.disabled.add(name);
        this.outages.forget(name);
        client.changes.tools++;
        this.forget(client);
        this.stale?.(name);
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
      () => {
        this.forget(added, added.source.config.transport === 'http');
        this.stale?.(source.name);
      },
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
    if (!this.completeCatalogs.has(server)) return;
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
  /** What an offer of these tool names leaves out, or nothing. */
  undeclared(offered: ReadonlySet<string>): string | undefined {
    return this.leftOut.note(offered);
  }
  /** How a search loads the catalogs that are not there yet. */
  loadWith(loader: McpLoader): void {
    this.finder.loadWith(loader);
  }
  /** How a search offers what it found to the running call. */
  onFound(offer: McpOffer): void {
    this.finder.onFound(offer);
  }
  /** The skills that a search names beside the tools. */
  alsoFind(skills: McpSkills): void {
    this.finder.alsoFind(skills);
  }
  /** Reports a server whose tools changed, appeared or disappeared. */
  onStale(listener: (server: string) => void): void {
    this.stale = listener;
  }
  /**
   * Whether the server's catalog may be read without being asked. An imported executable starts only
   * after a discovery call has named it.
   */
  loadable(name: string): boolean {
    const server = this.available(name);
    if (!server || !this.selected.has(name)) return false;
    const { source, config } = server.source;
    return !(source === 'codex' && config.transport === 'stdio') || server.status === 'ready';
  }
  /** The servers without a complete catalog. A changed sign-in makes a catalog stale. */
  unloaded(): string[] {
    return [...this.servers.values()].flatMap((server) => {
      const { name } = server.source;
      if (!this.loadable(name)) return [];
      server.grantStatus();
      return this.completeCatalogs.has(server) ? [] : [name];
    });
  }
  /** The selected servers as a search reports them. Nothing connects for this. */
  list(): { [key: string]: JsonValue; name: string }[] {
    return [...this.servers.values()]
      .filter((server) => this.selected.has(server.source.name))
      .map((server) => {
        const disabled = this.disabled.has(server.source.name);
        const warnings = this.idempotencyDiagnostics.warnings(server);
        const { resources, prompts } = server.changes;
        return {
          name: server.source.name,
          status: disabled ? 'disabled' : server.status,
          // A changed revision tells a subscriber to read the resource or prompt again.
          ...(resources || prompts ? { changes: { resources, prompts } } : {}),
          ...(!disabled && this.completeCatalogs.has(server)
            ? { tools: this.routeCatalog.serverRoutes(server).size }
            : {}),
          ...(warnings.length ? { warnings } : {}),
          ...(server.source.source === 'codex' && server.source.config.transport === 'stdio'
            ? { importedExecutable: true }
            : {}),
        };
      });
  }
  /** While watched, unreachable servers are checked and their return is reported. */
  watchOutages(returned: (server: string) => void): () => void {
    return this.outages.watch(returned);
  }
  private forget(server: McpClient, recoverable = false): void {
    this.routeCatalog.forget(server, recoverable);
  }
  discover(
    input: McpDiscoverInput,
    signal?: AbortSignal,
    context?: ToolExecutionContext,
  ): Promise<JsonValue> {
    return this.finder.find(input, signal, context);
  }
  /** Reads one server's catalog, after the announcement that an imported executable needs. */
  load(server: string, signal?: AbortSignal): Promise<JsonValue> {
    return this.finder.find({ query: '', server }, signal);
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
  writes(name: string): boolean {
    return this.routeCatalog.writes(name);
  }
  async accepts(name: string, input: JsonValue): Promise<boolean> {
    const route = await this.routeCatalog.complete(name);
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
      ? this.results.pack(this.tasks.list(offset), 'mcp:tasks')
      : { tasks: [], nextOffset: null };
  }
  /** An MCP task call by its call ID, or one page of a saved result by its result ID. */
  read(id: string, offset: number, fetched?: Fetched): JsonValue {
    if (!id.startsWith('call_')) return this.results.page(id, offset);
    if (!this.tasks) throw new Error('MCP tasks are unavailable');
    return this.results.pack(this.tasks.detail(id, offset, fetched), 'mcp:tasks');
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
    const results = this.results.copy();
    return (replacement) => {
      replacement.results = results;
    };
  }
}
