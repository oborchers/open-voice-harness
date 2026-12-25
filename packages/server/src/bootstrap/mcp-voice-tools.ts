import type { LiveTool, McpObservation, McpToolReload } from '@ovh/core/contracts';
import type { replaceableLive } from './replaceable-live';
import type { toolServices } from './tools';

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

/** Owns the tool offer of the running call: nothing else replaces it. */
export function mcpVoiceTools(
  provider: Provider,
  active: () => boolean,
  available: () => LiveTool[],
  serverFor: (tool: string) => string | undefined,
  fits: (tools: LiveTool[]) => boolean = () => true,
) {
  const connected = ({ name }: LiveTool) => name.includes('__') && serverFor(name) !== undefined;
  /** What the call should offer: nothing the provider refused, nothing that leaves no room. */
  function planned(): LiveTool[] {
    const tools = provider.admitted(available());
    if (!tools.some(connected) || fits(tools)) return tools;
    return tools.filter((tool) => !connected(tool));
  }
  /** The tools of OVH stay as the call has them. Those of connected servers are matched in full. */
  async function apply() {
    const current = active() ? provider.toolOffer() : undefined;
    if (!current) return 'unchanged' as const;
    const next = planned().filter(connected);
    const changed = differing(current.tools.filter(connected), next);
    for (const name of current.unconfirmed.keys())
      if (serverFor(name) !== undefined && !changed.includes(name)) changed.push(name);
    if (!changed.length) return 'unchanged' as const;
    const own = current.tools.filter((tool) => !connected(tool));
    return provider.updateToolOffer([...own, ...next], changed);
  }
  function status(tools: CatalogTools, enabled = true): Ready['tools'] {
    const offer = active() ? provider.toolOffer() : undefined;
    const declarations = planned();
    const generic = !enabled
      ? 'unavailable'
      : offer?.tools.some(({ name }) => name === 'mcp_call')
        ? 'current-call'
        : declarations.some(({ name }) => name === 'mcp_call')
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
  return { update, sync, status };
}

export function mcpVoiceSettings(
  provider: Provider,
  services: Pick<ReturnType<typeof toolServices>, 'mcp' | 'reloadMcpTools'>,
  ready: () => boolean,
  available: () => LiveTool[],
  fits: (tools: LiveTool[]) => boolean,
) {
  const serverFor = (name: string) => services.mcp.serverFor(name);
  const voice = mcpVoiceTools(provider, ready, available, serverFor, fits);
  return {
    sync: voice.sync,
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
