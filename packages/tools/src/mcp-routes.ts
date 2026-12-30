import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Digest, JsonValue } from '@ovh/core/contracts';
import { plainMcpServer } from '@ovh/core/contracts';
import type { McpClient } from './mcp-client';
import type { McpToolsPort } from './mcp-tools-port';
import {
  mcpProjection,
  selectedTool,
  forgetMcpRoutes,
  type McpRoute as Route,
} from './mcp-projection';
import { selectDeclarations } from './mcp-selection';
import { declaredToolBytes, declaredToolsTotal } from './context-limits';

function mcpNameHash(value: string, digest: Digest): string {
  return digest.hash(value).slice(0, 20);
}

export function qualifiedMcpName(server: string, tool: string, digest: Digest): string {
  const name = `${server}__${tool}`;
  if (name.length <= 64 && plainMcpServer(name) === server) return name;
  return `${name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 21)}___${mcpNameHash(server, digest)}${mcpNameHash(tool, digest)}`;
}

export class McpRoutes {
  /** Qualified names that were looked up, newest first. */
  private found: string[] = [];
  constructor(private readonly port: McpToolsPort) {}
  forget(server: McpClient, recoverable = false): void {
    this.drop(server, recoverable);
    this.redeclare();
  }
  private drop(server: McpClient, recoverable = false): void {
    this.port.completeCatalogs.delete(server);
    this.port.idempotencyDiagnostics.clear(server);
    server.source.qualifiedNames = [];
    forgetMcpRoutes(
      server,
      this.port.routes,
      this.port.invalidated,
      this.port.registry,
      recoverable,
    );
  }
  private describe(
    server: McpClient,
    descriptors: Tool[],
    previousRoutes = this.port.routes,
  ): void {
    for (const tool of descriptors) {
      if (!selectedTool(server.source.config, tool.name)) continue;
      const name = this.name(server, tool.name);
      const original = previousRoutes.get(name);
      if (this.port.routes.has(name)) this.port.registry?.removeTool(name, this.source(name));
      const approvalKey = `${name}@${this.port.runtime.digest.hash(JSON.stringify([tool, server.taskEndpoint(), server.taskAccount()]))}`;
      const source = `mcp:${server.source.name}/${tool.name}`;
      const entry = mcpProjection(server, tool, name, this.port.registry, {
        source,
        description: original?.approvalKey === approvalKey ? original.description : undefined,
      });
      const route: Route = {
        server,
        tool: tool.name,
        ...entry.displayName,
        description: entry.externalDescription,
        schema: tool.inputSchema,
        approvalKey,
        readOnly: entry.readOnly,
        entry,
      };
      this.port.routes.set(name, route);
    }
  }
  private publish(server: McpClient, descriptors: Tool[], previousRoutes = this.port.routes): void {
    const describe = () => this.describe(server, descriptors, previousRoutes);
    try {
      if (this.port.registry) this.port.registry.batch(describe);
      else describe();
    } catch (error) {
      // Nothing was stored, so no route of this catalog may stay.
      this.forget(server);
      throw error;
    }
    server.source.qualifiedNames = [...this.serverRoutes(server)].flatMap(([name, route]) =>
      this.unfit(route) ? [] : [name],
    );
    this.redeclare();
  }
  /** Registers every fit tool as callable and offers the selected ones, in configured order. */
  private redeclare(): void {
    const { registry, completeCatalogs, servers } = this.port;
    if (!registry) return;
    const catalogs = [...servers.values()].map((server) => ({
      complete: completeCatalogs.has(server),
      // A tool that the profile does not allow takes no room from one that it does.
      routes: [...this.serverRoutes(server)].filter(
        ([name, route]) => !this.unfit(route) && registry.permits(name, true),
      ),
    }));
    const offered = selectDeclarations(
      this.found,
      catalogs.map(({ complete, routes }) => ({
        complete,
        tools: routes.map(([name, { entry }]) => ({ name, bytes: entry.bytes })),
      })),
      declaredToolsTotal - registry.ownCount(),
    );
    for (const [name, route] of catalogs.flatMap(({ routes }) => routes)) {
      this.register(name, route);
      if (!offered.has(name)) registry.withdrawTool(name, this.source(name));
    }
  }
  /** A tool without a direct handler stays reachable through mcp_call. */
  private unfit({ entry: { bytes, supported } }: Route): boolean {
    return !supported || bytes > declaredToolBytes;
  }
  /** Looked-up tools keep a direct declaration, newest first. */
  keep(names: string[]): void {
    this.found = [...names, ...this.found.filter((name) => !names.includes(name))];
    this.redeclare();
  }
  private register(name: string, route: Route): void {
    const { approvalKey } = route;
    this.port.registry?.replaceTool(
      route.entry.native,
      (input, signal, context) =>
        this.port.execute(name, input, signal, { ...context, approvalKey }),
      `mcp:${route.server.source.name}/${route.tool}`,
      (input) => ({ name, input, approvalKey }),
    );
  }
  private name(server: McpClient, tool: string): string {
    return qualifiedMcpName(server.source.name, tool, this.port.runtime.digest);
  }
  /** Changes when the server reports another catalog or another account is signed in. */
  private revision(server: McpClient): string {
    server.grantStatus();
    return JSON.stringify([server.changes.tools, server.taskEndpoint(), server.taskAccount()]);
  }
  /** Reads every page and replaces the server's catalog, unless it went stale on the way. */
  private async load(server: McpClient, signal: AbortSignal) {
    const current = this.revision(server);
    const result = await server.freshCatalog(signal);
    if (!('tools' in result)) return { failure: result };
    if (current !== this.revision(server) || this.port.available(server.source.name) !== server)
      return { failure: { status: 'catalog changed' } };
    signal.throwIfAborted();
    const before = this.serverRoutes(server);
    this.drop(server);
    this.port.completeCatalogs.add(server);
    this.publish(server, result.tools, before);
    this.port.idempotencyDiagnostics.observe(server, result.tools, (name, text) =>
      this.port.runtime.stderr?.(name, text),
    );
    return { before };
  }
  /** An imported executable is named once before a later request starts it. */
  disclose(server: McpClient) {
    if (
      server.source.source === 'codex' &&
      server.source.config.transport === 'stdio' &&
      server.status === 'idle'
    ) {
      server.status = 'disclosed';
      return {
        status: 'announcement required' as const,
        server: server.source.name,
        command: server.source.config.command!,
        args: server.source.config.args ?? [],
        next: 'Name this server and executable to the user before searching it again.',
      };
    }
  }
  async reload(name: string, signal: AbortSignal) {
    const server = this.port.available(name);
    if (!server) return;
    const announcement = this.disclose(server);
    if (announcement)
      return { status: 'announcement-required' as const, command: announcement.command };
    const loaded = await this.load(server, signal);
    if ('failure' in loaded)
      return {
        status:
          loaded.failure.status === 'needs auth' ? ('needs-auth' as const) : ('failed' as const),
      };
    const { before } = loaded;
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
  /** Reads the whole catalog and returns why it could not, if so. */
  async read(server: McpClient, signal: AbortSignal): Promise<JsonValue | undefined> {
    const loaded = await this.load(server, signal);
    return 'failure' in loaded ? loaded.failure : undefined;
  }
  /** The route of a call, after reading the catalog of a ready server that has none. */
  async complete(name: string, signal = new AbortController().signal): Promise<Route | undefined> {
    const existing = this.port.routes.get(name);
    if (existing) return existing;
    const nameOfServer = this.serverFor(name);
    const server = nameOfServer ? this.port.available(nameOfServer) : undefined;
    if (!server || server.status !== 'ready' || this.port.completeCatalogs.has(server)) return;
    await this.read(server, signal);
    return this.port.routes.get(name);
  }
  serverRoutes(server: McpClient) {
    return new Map([...this.port.routes].filter(([, route]) => route.server === server));
  }
  serverFor(name: string): string | undefined {
    const encoded = /^[a-zA-Z0-9_-]{1,21}___([a-f0-9]{20})[a-f0-9]{20}$/.exec(name);
    if (!encoded) return plainMcpServer(name);
    return [...this.port.servers.keys()].find(
      (server) => mcpNameHash(server, this.port.runtime.digest) === encoded[1],
    );
  }
  source(name: string): string {
    const route = this.knownRoute(name);
    return route ? `mcp:${route.server.source.name}/${route.tool}` : 'mcp:catalog';
  }
  displayName(name: string): string | undefined {
    return this.knownRoute(name)?.displayName;
  }
  /** Whether the tool of this name is one of a server that does not declare `readOnlyHint`. */
  writes(name: string): boolean {
    return this.knownRoute(name)?.readOnly === false;
  }
  knownRoute(name: string): Route | undefined {
    return this.port.routes.get(name) ?? this.port.invalidated.get(name);
  }
}
