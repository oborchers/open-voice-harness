import { QueryClient } from '@tanstack/react-query';

/**
 * One cache per mounted app. Events keep it current, so nothing expires by age, and a
 * loopback server stays reachable without a network. A failed read offers "Try again".
 */
export function serverState(): QueryClient {
  const once = { retry: false, networkMode: 'always' } as const;
  return new QueryClient({
    defaultOptions: {
      queries: {
        ...once,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: once,
    },
  });
}

const scheduled = new WeakMap<QueryClient, Set<string>>();

/**
 * Read everything shown under the prefix again. Signals of one tick become one refresh.
 * A first load has no data yet, so invalidation alone would keep the running request and
 * lose the change behind it. Cancelling first starts it again.
 */
export function refresh(
  client: QueryClient,
  prefix:
    'inbox' | 'conversations' | 'settings' | 'texts' | 'decisions' | 'documents' | 'canvas-places',
): void {
  const waiting = scheduled.get(client) ?? new Set<string>();
  scheduled.set(client, waiting);
  if (waiting.has(prefix)) return;
  waiting.add(prefix);
  queueMicrotask(() => {
    waiting.delete(prefix);
    const filter = { queryKey: [prefix] };
    void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
  });
}
