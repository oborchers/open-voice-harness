import type { McpCall } from '@ovh/core/contracts';

/** Optional capability of the MCP client increment; invocation remains the shared port. */
export interface DiscoverableMcp extends McpCall {
  discover?: (server: string) => Promise<unknown>;
}
export function discoveringMcp(client: DiscoverableMcp, servers: readonly string[] = []): McpCall {
  const discovered = new Map<string, Promise<unknown>>();
  const names = [...servers].sort((a, b) => b.length - a.length);
  return {
    invoke: async (name, input) => {
      if (client.discover) {
        const server = serverName(name, names);
        let ready = discovered.get(server);
        if (!ready) {
          ready = Promise.resolve()
            .then(async () => {
              const result = await client.discover!(server);
              if (
                result &&
                typeof result === 'object' &&
                'status' in result &&
                result.status !== 'ready'
              )
                throw new Error('MCP discovery is not ready');
              return result;
            })
            .catch((error: unknown) => {
              discovered.delete(server);
              throw error;
            });
          discovered.set(server, ready);
        }
        await ready;
      }
      return client.invoke(name, input);
    },
  };
}
function serverName(name: string, configured: readonly string[]): string {
  const known = configured.find(
    (server) => name.startsWith(`mcp__${server}__`) || name.startsWith(`${server}__`),
  );
  if (known) return known;
  const separator = name.indexOf('__', 5);
  if (!name.startsWith('mcp__') || separator <= 5 || separator + 2 >= name.length)
    throw new Error('External MCP operation requires a qualified tool name');
  return name.slice(5, separator);
}
