import type {
  LiveModelCatalogPorts,
  RegisteredLiveAdapter,
  RuntimeConfig,
  SlotResolver,
} from '@ovh/core/contracts';
import {
  adapterModelCatalog,
  adapterTextCatalog,
  hasResponsesChoices,
  listOpenAiModels,
  openAiModelsUrl,
} from '@ovh/live';
import { liveCatalogGet } from '../platform/provider';
import { digest } from '../platform/runtime';
import type { SecretOptions } from '../platform/secrets';
import { dispatcherSecrets, liveSecrets, summarySecrets } from './secrets';

type Options = SecretOptions & { catalogGet?: LiveModelCatalogPorts['get'] };
type List = NonNullable<RegisteredLiveAdapter['listModels']>;
type Profile = RuntimeConfig['profile'];
type Source = {
  endpoint: string;
  list: List;
  resolve: SlotResolver;
  slots: readonly { slot: string; required?: boolean }[];
};
export type CatalogRead = boolean | 'refresh';
export type CatalogResult =
  { status: 'ready'; models: string[] } | { status: 'unavailable' | 'unchecked' };

type Entry = {
  pending?: Promise<CatalogResult>;
  result: CatalogResult;
  expires: number;
};

const unchecked = { status: 'unchecked' } as const;
const unavailable = { status: 'unavailable' } as const;

export function liveModels(profile: Profile, options: Options) {
  const cache = catalogCache(options.catalogGet);
  const responses = (secret: SlotResolver, read: CatalogRead) =>
    cache(
      {
        endpoint: openAiModelsUrl,
        list: listOpenAiModels,
        resolve: secret,
        slots: [{ slot: 'api_key', required: true }],
      },
      read,
    );
  return {
    async forAdapter(
      definition: RegisteredLiveAdapter,
      read: CatalogRead,
    ): Promise<Record<string, CatalogResult>> {
      const catalog = adapterModelCatalog(definition);
      if (!catalog) return {};
      const { descriptor } = definition;
      const result = await cache(
        {
          endpoint: catalog.endpoint,
          list: catalog.list,
          resolve: liveSecrets(profile, descriptor, options).resolve,
          slots: descriptor.secrets,
        },
        read,
      );
      return Object.fromEntries(
        Object.entries(catalog.fields).map(([field, project]) => [
          field,
          result.status === 'ready' ? { ...result, models: project(result.models) } : result,
        ]),
      );
    },
    /** Text models of the voice adapter's key, for typed replies without a dispatcher. */
    async forText(definition: RegisteredLiveAdapter, read: CatalogRead, active = profile) {
      const catalog = adapterTextCatalog(definition);
      if (!catalog || active.dispatcher) return;
      const { descriptor } = definition;
      return cache(
        {
          ...catalog,
          resolve: liveSecrets(active, descriptor, options).resolve,
          slots: descriptor.secrets,
        },
        read,
      );
    },
    forRole(role: 'dispatcher' | 'summary', read: CatalogRead, active = profile) {
      if (role === 'dispatcher' && active.dispatcher && hasResponsesChoices(active.dispatcher))
        return responses(dispatcherSecrets(active, options).resolve, read);
      if (role === 'summary' && active.summary?.adapter === 'responses')
        return responses(summarySecrets(active, options).resolve, read);
      return Promise.resolve(unchecked);
    },
  };
}

/** Which endpoint and credential a cached list belongs to, without keeping the credential. */
export async function credentialIdentity(source: Pick<Source, 'endpoint' | 'resolve' | 'slots'>) {
  const values = await Promise.all(
    source.slots.map(async ({ slot, required }) => {
      const value = await Promise.resolve()
        .then(source.resolve(slot))
        .catch(() => undefined);
      if (required && !value) throw new Error('Catalog credential unavailable');
      return [slot, value] as const;
    }),
  );
  return digest.hash(JSON.stringify([source.endpoint, values]));
}

function catalogCache(get: Options['catalogGet']) {
  const entries = new Map<string, Entry>();
  return async (source: Source, read: CatalogRead) => {
    if (!read && !entries.size) return unchecked;
    const bound = await credentialIdentity(source).catch(() => undefined);
    if (!bound) return unchecked;
    const existing = entries.get(bound);
    const now = Date.now();
    if (!read) return existing && existing.expires > now ? existing.result : unchecked;
    if (existing?.pending) return currentResult(existing.pending, source, bound);
    if (read !== 'refresh' && existing && existing.expires > now) return existing.result;
    if (!existing && entries.size >= 32) entries.delete(entries.keys().next().value!);
    const entry: Entry = { result: unchecked, expires: 0 };
    entries.set(bound, entry);
    entry.pending = requestCatalog(source.list, source.resolve, get).then((result) => {
      delete entry.pending;
      entry.result = result;
      entry.expires = Date.now() + (result.status === 'ready' ? 300_000 : 15_000);
      return result;
    });
    return currentResult(entry.pending, source, bound);
  };
}

async function currentResult(pending: Promise<CatalogResult>, source: Source, identity: string) {
  const result = await pending;
  const current = await credentialIdentity(source).catch(() => undefined);
  return current === identity ? result : unavailable;
}

async function requestCatalog(
  list: List,
  secret: SlotResolver,
  get: Options['catalogGet'],
): Promise<CatalogResult> {
  const signal = AbortSignal.timeout(2500);
  try {
    const models = await list({
      secret,
      get: (url, authorization) => {
        signal.throwIfAborted();
        return get ? get(url, authorization) : liveCatalogGet(url, authorization, signal);
      },
    });
    return { status: 'ready', models: [...new Set(models)].sort() };
  } catch {
    return unavailable;
  }
}
