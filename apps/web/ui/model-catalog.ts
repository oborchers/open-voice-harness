import { useCallback, useEffect, useMemo } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LiveSettings } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import { refresh as readAgain } from '../platform/server-state';
import { settingsQueries } from './settings-queries';

function unavailable({ adapters, modelRoles }: LiveSettings) {
  return (
    adapters.some(({ catalog }) => catalog === 'unavailable') ||
    modelRoles?.dispatcher?.catalog === 'unavailable' ||
    modelRoles?.summary?.catalog === 'unavailable'
  );
}

/**
 * The provider's model lists. The read is kept out of the settings prefix, since it is slow,
 * and its answer becomes the live settings, so there is one copy of them.
 */
export function useModelCatalog(api: Api, context: string) {
  const client = useQueryClient();
  const key = useMemo(() => ['model-catalog', context], [context]);
  const state = useQuery<'ready' | 'partial'>({ queryKey: key, queryFn: skipToken });
  useEffect(() => () => void client.resetQueries({ queryKey: key }), [api, client, key]);
  const loadCatalog = useCallback(
    (refresh = false) => {
      const live = settingsQueries.live(api);
      return client
        .query({
          queryKey: key,
          staleTime: 0,
          queryFn: async ({ signal }) => {
            const before = client.getQueryState(live.queryKey)?.dataUpdateCount;
            const settings = await api.liveSettings(true, refresh);
            if (signal.aborted) return 'ready' as const;
            const changed = client.getQueryState(live.queryKey)?.dataUpdateCount !== before;
            await client.cancelQueries({ queryKey: live.queryKey });
            client.setQueryData(live.queryKey, settings);
            // These lists may be older than a change that arrived while they were read.
            if (changed && before !== undefined) readAgain(client, 'settings');
            return unavailable(settings) ? ('partial' as const) : ('ready' as const);
          },
        })
        .then(
          () => {},
          () => {},
        );
    },
    [api, client, key],
  );
  const catalog: 'loading' | 'failed' | 'partial' | undefined = state.isFetching
    ? 'loading'
    : state.isError
      ? 'failed'
      : state.data === 'partial'
        ? 'partial'
        : undefined;
  return {
    catalog,
    loadCatalog,
    refreshCatalog: () => loadCatalog(true),
    invalidateCatalog: () => void client.resetQueries({ queryKey: key }),
  };
}
