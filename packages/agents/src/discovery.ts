import { plainMcpServer } from '@ovh/core/contracts';
import type { McpCall } from '@ovh/core/contracts';

/** Optional capability of the MCP client increment; invocation remains the shared port. */
export interface DiscoverableMcp extends McpCall {
  discover?: (server: string) => Promise<unknown>;
  serverFor?: (name: string) => string | undefined;
}
export function discoveringMcp(client: DiscoverableMcp): McpCall {
  const discovered = new Map<string, Promise<unknown>>();
  const prepare = async (name: string) => {
    if (client.discover) {
      const server = client.serverFor ? client.serverFor(name) : plainMcpServer(name);
      if (!server) throw new Error('External MCP operation requires a qualified tool name');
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
  };
  return {
    ...(client.accepts
      ? {
          accepts: async (name, input) => {
            await prepare(name);
            return client.accepts!(name, input);
          },
        }
      : {}),
    invoke: async (name, input, signal, options) => {
      await prepare(name);
      return client.invoke(name, input, signal, options);
    },
  };
}
