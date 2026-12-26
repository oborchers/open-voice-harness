import type { LiveTool, McpObservation, McpToolReload } from '@ovh/core/contracts';
import type { replaceableLive } from './replaceable-live';
import type { toolServices } from './tools';
import { callTool, searchTool } from './mcp-search-note';

type Provider = ReturnType<typeof replaceableLive>;
type Ready = Extract<McpToolReload, { status: 'ready' }>;
type Catalog = Pick<Ready, 'added' | 'removed' | 'updated'> & {
  status: 'ready';
  tools: Pick<Ready['tools'][number], 'name' | 'qualifiedName'>[];
};
type CatalogTools = Catalog['tools'];

function sameTool(left: LiveTool | undefined, right: LiveTool | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Names whose declaration differs between the two offers. */
function differing(before: LiveTool[], after: LiveTool[]): string[] {
  return [...new Set([...before, ...after].map(({ name }) => name))].filter(
    (name) =>
      !sameTool(
        before.find((tool) => tool.name === name),
        after.find((tool) => tool.name === name),
      ),
  );
}

/**
 * The offer after a change. The tools of OVH stay as the call has them, except for what the search
 * tool says is missing and whether mcp_call is needed. Those of connected servers are matched in
 * full.
 */
function replaced(
  current: LiveTool[],
  declarations: LiveTool[],
  connected: (tool: LiveTool) => boolean,
): LiveTool[] {
  const search = declarations.find(({ name }) => name === searchTool);
  const own = current
    .filter((tool) => !connected(tool) && tool.name !== callTool)
    .map((tool) => (tool.name === searchTool && search ? search : tool));
  const call = declarations.filter(({ name }) => name === callTool);
  return [...own, ...call, ...declarations.filter(connected)];
}

interface OfferRules {
  /** Whether the startup instructions leave room for these tools. */
  fits?: (tools: LiveTool[]) => boolean;
  /** Adds what the tools leave out. */
  named?: (tools: LiveTool[]) => LiveTool[];
  /** Drops mcp_call while every tool has a declaration. */
  spare?: (tools: LiveTool[]) => LiveTool[];
}

/** Owns the tool offer of the running call: nothing else replaces it. */
export function mcpVoiceTools(
  provider: Provider,
  active: () => boolean,
  available: () => LiveTool[],
  serverFor: (tool: string) => string | undefined,
  { fits = () => true, named = (tools) => tools, spare = (tools) => tools }: OfferRules = {},
) {
  const connected = ({ name }: LiveTool) => name.includes('__') && serverFor(name) !== undefined;
  /** What the call should offer: nothing the provider refused, nothing that leaves no room. */
  function planned(): LiveTool[] {
    const tools = provider.admitted(available());
    const fitting =
      !tools.some(connected) || fits(tools) ? tools : tools.filter((tool) => !connected(tool));
    // An offer that cannot change later keeps mcp_call for what arrives.
    const changeable =
      provider.current().updateTools !== undefined && !provider.resolved().fixedTools;
    return named(changeable ? spare(fitting) : fitting);
  }
  async function apply() {
    const current = active() ? provider.toolOffer() : undefined;
    if (!current) return 'unchanged' as const;
    const next = replaced(current.tools, planned(), connected);
    const changed = differing(current.tools, next);
    for (const name of current.unconfirmed.keys())
      if (serverFor(name) !== undefined && !changed.includes(name)) changed.push(name);
    if (!changed.length) return 'unchanged' as const;
    return provider.updateToolOffer(next, changed);
  }
  function status(tools: CatalogTools, enabled = true): Ready['tools'] {
    const offer = active() ? provider.toolOffer() : undefined;
    const declarations = planned();
    const generic = !enabled
      ? 'unavailable'
      : offer?.tools.some(({ name }) => name === callTool)
        ? 'current-call'
        : declarations.some(({ name }) => name === callTool)
          ? 'next-call'
          : 'unavailable';
    return tools.map((tool) => {
      const declaration = enabled
        ? declarations.find(({ name }) => name === tool.qualifiedName)
        : undefined;
      const actual = offer?.tools.find(({ name }) => name === tool.qualifiedName);
      const direct = !declaration
        ? 'unavailable'
        : !sameTool(declaration, actual)
          ? 'next-call'
          : (offer?.unconfirmed.get(tool.qualifiedName) ?? 'current-call');
      return { ...tool, direct, generic };
    });
  }
  // Each replacement builds on the declarations left by the one before it.
  let pending: Promise<unknown> = Promise.resolve();
  function queued<T>(work: () => Promise<T>): Promise<T> {
    const next = pending.then(work);
    pending = next.catch(() => {});
    return next;
  }
  const update = (catalog: Catalog) =>
    queued(async () => {
      const directUpdate = await apply();
      return { ...catalog, directUpdate, tools: status(catalog.tools) };
    });
  /** A failed replacement leaves the offer as it was. The next change tries again. */
  const sync = () =>
    queued(apply).then(
      () => {},
      () => {},
    );
  // What the provider refused is called through mcp_call, which the next replacement adds.
  provider.onRefused(() => void sync());
  /** Offers what a search found and returns the names that the running call can call. */
  async function offerFound(names: string[]): Promise<ReadonlySet<string>> {
    await sync();
    // A refusal queued one more replacement. The answer waits for it, too.
    await pending;
    const found = status(names.map((name) => ({ name, qualifiedName: name })));
    return new Set(
      found
        .filter(({ direct }) => direct === 'current-call' || direct === 'sent')
        .map(({ qualifiedName }) => qualifiedName),
    );
  }
  return { update, sync, status, offerFound };
}

export function mcpVoiceSettings(
  provider: Provider,
  services: Pick<ReturnType<typeof toolServices>, 'mcp' | 'reloadMcpTools'>,
  ready: () => boolean,
  available: () => LiveTool[],
  rules: OfferRules,
) {
  const serverFor = (name: string) => services.mcp.serverFor(name);
  const voice = mcpVoiceTools(provider, ready, available, serverFor, rules);
  return {
    sync: voice.sync,
    offerFound: voice.offerFound,
    mcpStatus(name: string, enabled: boolean) {
      const tools = services.mcp.catalog(name);
      return {
        status: services.mcp.taskClient(name)?.status,
        tools: tools && voice.status(tools, enabled),
      };
    },
    async reloadMcpTools(name: string, signal: AbortSignal) {
      const catalog = await services.reloadMcpTools(name, signal);
      return catalog?.status === 'ready' ? voice.update(catalog) : catalog;
    },
    recordMcpProbe: (event: McpObservation) => services.mcp.recordProbe(event),
    withdrawMcpTools: () =>
      voice.update({ status: 'ready', tools: [], added: [], updated: [], removed: [] }),
  };
}
