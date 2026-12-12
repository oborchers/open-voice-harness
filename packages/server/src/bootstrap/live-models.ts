import type {
  LiveModelCatalogPorts,
  RegisteredLiveAdapter,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { liveCatalogGet } from '../platform/provider';
import type { SecretOptions } from '../platform/secrets';
import { liveSecrets } from './secrets';

type Options = SecretOptions & { catalogGet?: LiveModelCatalogPorts['get'] };

export function liveModels(profile: RuntimeConfig['profile'], options: Options) {
  const cache = new Map<string, { expires: number; pending: Promise<string[]> }>();
  return function models(definition: RegisteredLiveAdapter): Promise<string[]> {
    const list = definition.listModels?.bind(definition);
    if (!list) return Promise.resolve([]);
    const { descriptor } = definition;
    const existing = cache.get(descriptor.id);
    if (existing && existing.expires > Date.now()) return existing.pending;
    const signal = AbortSignal.timeout(2500);
    const secret = liveSecrets(profile, descriptor, options).resolve;
    const pending = Promise.resolve()
      .then(() =>
        list({
          secret,
          get: (url, authorization) => {
            signal.throwIfAborted();
            return options.catalogGet
              ? options.catalogGet(url, authorization)
              : liveCatalogGet(url, authorization, signal);
          },
        }),
      )
      .then((rows) => {
        if (!rows.length) throw new Error('Empty model list');
        return [...new Set(rows)].sort();
      })
      .catch(() => {
        console.warn(`Live model list unavailable for ${descriptor.id}. Using its static catalog.`);
        return [];
      });
    cache.set(descriptor.id, { expires: Date.now() + 300_000, pending });
    return pending;
  };
}
