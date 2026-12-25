import type { McpTools } from '@ovh/tools';

interface Run<R> {
  work: Promise<R>;
  /** Asked for again while running, so what it read may be old. */
  again: boolean;
  announce: boolean;
}

/**
 * The one way catalogs are loaded without a model asking for them. Requests for one server share a
 * run. Nothing waits for it unless asked to.
 */
export function mcpCatalogs<R>(
  mcp: McpTools,
  load: (server: string, signal: AbortSignal) => Promise<R>,
) {
  const closing = new AbortController();
  const runs = new Map<string, Run<R>>();
  const listeners = new Set<() => void>();
  const changed = () => {
    if (!closing.signal.aborted) for (const listener of listeners) listener();
  };
  function run(server: string, announce: boolean): Promise<R> {
    const current = runs.get(server);
    if (current) {
      current.again = true;
      current.announce ||= announce;
      return current.work;
    }
    const state = { again: false, announce } as Run<R>;
    runs.set(server, state);
    const read = async () => {
      try {
        let result: R;
        do {
          state.again = false;
          result = await load(server, closing.signal);
        } while (state.again && !closing.signal.aborted);
        return result;
      } finally {
        runs.delete(server);
        if (state.announce) changed();
      }
    };
    state.work = read();
    return state.work;
  }
  /** A failed load leaves the last catalog. The next call to the server reports why. */
  const background = (server: string) => void run(server, true).catch(() => {});
  // Deferred, so that whoever switched a server off can report its own replacement first.
  mcp.onStale((server) => (mcp.loadable(server) ? background(server) : queueMicrotask(changed)));
  /** The result of the running load of a server, or of a new one. */
  const join = async (server: string) => runs.get(server)?.work ?? run(server, true);
  mcp.loadWith(join);
  return {
    /** A load someone asked for. Its caller tells the call about the result. */
    request: async (server: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      return run(server, false);
    },
    refresh: background,
    /** A load that is already running is left as it is. */
    loadMissing(): void {
      for (const server of mcp.unloaded()) if (!runs.has(server)) background(server);
    },
    onChanged(listener: () => void): void {
      listeners.add(listener);
    },
    close(): void {
      closing.abort();
      listeners.clear();
    },
  };
}
