import { useCallback, useEffect, useRef, useState } from 'react';
import type { LiveSettings } from '@ovh/core/contracts';
import type { Api } from '../platform/api';

const freshMs = 5 * 60_000;

export function useModelCatalog(api: Api, replace: (value: LiveSettings) => void, context: string) {
  const [catalog, setCatalog] = useState<'loading' | 'failed' | 'partial'>();
  const generation = useRef(0);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const loadedAt = useRef(0);
  const identity = useRef({ api, context });
  if (identity.current.api !== api || identity.current.context !== context) {
    identity.current = { api, context };
    generation.current++;
    pending.current = undefined;
    loadedAt.current = 0;
  }
  useEffect(
    () => () => {
      generation.current++;
      pending.current = undefined;
    },
    [api, context],
  );
  const invalidateCatalog = () => {
    generation.current++;
    pending.current = undefined;
    loadedAt.current = 0;
    setCatalog(undefined);
  };
  const loadCatalog = useCallback(
    (refresh = false) => {
      if (pending.current) return pending.current;
      const request = ++generation.current;
      setCatalog('loading');
      const work = api
        .liveSettings(true, refresh)
        .then(
          (settings) => {
            if (request !== generation.current) return;
            replace(settings);
            const roles = settings.modelRoles;
            const unavailable =
              settings.adapters.some(({ catalog }) => catalog === 'unavailable') ||
              roles?.dispatcher?.catalog === 'unavailable' ||
              roles?.summary?.catalog === 'unavailable';
            // Only a complete answer counts as fresh, so a partial one is read again on opening.
            loadedAt.current = unavailable ? 0 : Date.now();
            setCatalog(unavailable ? 'partial' : undefined);
          },
          () => request === generation.current && setCatalog('failed'),
        )
        .then(() => {
          if (request === generation.current) pending.current = undefined;
        });
      pending.current = work;
      return work;
    },
    [api, context, replace],
  );
  /** Opening a panel reads the list again only when the preloaded one is older than a few minutes. */
  const ensureCatalog = useCallback(
    () => (Date.now() - loadedAt.current < freshMs ? undefined : loadCatalog()),
    [loadCatalog],
  );
  return {
    catalog,
    loadCatalog,
    ensureCatalog,
    invalidateCatalog,
    refreshCatalog: () => loadCatalog(true),
  };
}
