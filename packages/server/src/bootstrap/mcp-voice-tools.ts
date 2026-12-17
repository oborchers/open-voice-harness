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

export function mcpVoiceTools(
  provider: Provider,
  active: () => boolean,
  available: () => LiveTool[],
  serverFor: (tool: string) => string | undefined,
) {
  // Two operators can reload different servers. Build each replacement from
  // the declarations left by the preceding update on this call.
  let pending = Promise.resolve();
  async function apply(server: string, catalog: Catalog): Promise<Ready> {
    const planned = available();
    const current = active() ? provider.toolOffer() : undefined;
    const belongsToServer = ({ name }: LiveTool) => serverFor(name) === server;
    const candidate = planned.filter(belongsToServer);
    const previous = current?.tools.filter(belongsToServer) ?? [];
    const changed = [...new Set([...previous, ...candidate].map(({ name }) => name))].filter(
      (name) =>
        !sameTool(
          previous.find((tool) => tool.name === name),
          candidate.find((tool) => tool.name === name),
        ),
    );
    for (const name of current?.unconfirmed.keys() ?? []) {
      if (serverFor(name) === server && !changed.includes(name)) changed.push(name);
    }
    const directUpdate =
      current && changed.length
        ? await provider.updateToolOffer(
            [...current.tools.filter((tool) => !belongsToServer(tool)), ...candidate],
            changed,
          )
        : 'unchanged';
    return { ...catalog, directUpdate, tools: status(catalog.tools) };
  }
  function status(tools: CatalogTools, enabled = true): Ready['tools'] {
    const offer = active() ? provider.toolOffer() : undefined;
    const planned = available();
    const generic = !enabled
      ? 'unavailable'
      : offer?.tools.some(({ name }) => name === 'mcp_call')
        ? 'current-call'
        : planned.some(({ name }) => name === 'mcp_call')
          ? 'next-call'
          : 'unavailable';
    return tools.map((tool) => {
      const declaration = enabled
        ? planned.find(({ name }) => name === tool.qualifiedName)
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
  function update(server: string, catalog: Catalog) {
    const work = pending.then(() => apply(server, catalog));
    pending = work.then(
      () => {},
      () => {},
    );
    return work;
  }
  return { update, status };
}

export function mcpVoiceSettings(
  provider: Provider,
  services: Pick<ReturnType<typeof toolServices>, 'mcp' | 'reloadMcpTools'>,
  ready: () => boolean,
  available: () => LiveTool[],
) {
  const voice = mcpVoiceTools(provider, ready, available, (name) => services.mcp.serverFor(name));
  return {
    mcpStatus(name: string, enabled: boolean) {
      const tools = services.mcp.catalog(name);
      return {
        status: services.mcp.taskClient(name)?.status,
        tools: tools && voice.status(tools, enabled),
      };
    },
    async reloadMcpTools(name: string, signal: AbortSignal) {
      const catalog = await services.reloadMcpTools(name, signal);
      return catalog?.status === 'ready' ? voice.update(name, catalog) : catalog;
    },
    recordMcpProbe: (event: McpObservation) => services.mcp.recordProbe(event),
    withdrawMcpTools: (name: string) =>
      voice.update(name, { status: 'ready', tools: [], added: [], updated: [], removed: [] }),
  };
}
