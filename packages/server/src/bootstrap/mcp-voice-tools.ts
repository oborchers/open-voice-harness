import type { LiveTool, McpToolReload } from '@ovh/core/contracts';
import type { replaceableLive } from './replaceable-live';

type Provider = ReturnType<typeof replaceableLive>;
type Ready = Extract<McpToolReload, { status: 'ready' }>;
type Catalog = Pick<Ready, 'added' | 'removed' | 'updated'> & {
  status: 'ready';
  tools: Pick<Ready['tools'][number], 'name' | 'qualifiedName'>[];
};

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
    const offer = active() ? provider.toolOffer() : undefined;
    const generic = offer?.tools.some(({ name }) => name === 'mcp_call')
      ? 'current-call'
      : planned.some(({ name }) => name === 'mcp_call')
        ? 'next-call'
        : 'unavailable';
    return {
      ...catalog,
      directUpdate,
      tools: catalog.tools.map((tool) => {
        const declaration = candidate.find(({ name }) => name === tool.qualifiedName);
        const actual = offer?.tools.find(({ name }) => name === tool.qualifiedName);
        const direct = !declaration
          ? 'unavailable'
          : !sameTool(declaration, actual)
            ? 'next-call'
            : (offer?.unconfirmed.get(tool.qualifiedName) ?? 'current-call');
        return { ...tool, direct, generic };
      }),
    };
  }
  return (server: string, catalog: Catalog) => {
    const work = pending.then(() => apply(server, catalog));
    pending = work.then(
      () => {},
      () => {},
    );
    return work;
  };
}
