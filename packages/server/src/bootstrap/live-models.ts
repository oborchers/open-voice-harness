import type {
  LiveModelCatalogPorts,
  RegisteredLiveAdapter,
  RuntimeConfig,
  SlotResolver,
} from '@ovh/core/contracts';
import {
  geminiModelsUrl,
  gptLiveCatalog,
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
    async forAdapter(definition: RegisteredLiveAdapter, read: CatalogRead) {
      const { descriptor } = definition;
      const listModels = definition.listModels?.bind(definition);
      if (!listModels) return { voice: unchecked, reasoning: unchecked };
      const secret = liveSecrets(profile, descriptor, options).resolve;
      if (descriptor.id === 'gpt-live') {
        const reasoning = await responses(secret, read);
        const voice =
          reasoning.status === 'ready'
            ? { ...reasoning, models: gptLiveCatalog(reasoning.models) }
            : reasoning;
        return { voice, reasoning };
      }
      const endpoint = descriptor.id === 'gemini-live' ? geminiModelsUrl : descriptor.id;
      return {
        voice: await cache(
          { endpoint, list: listModels, resolve: secret, slots: descriptor.secrets },
          read,
        ),
        reasoning: unchecked,
      };
    },
    forRole(role: 'dispatcher' | 'summary', read: CatalogRead) {
      if (role === 'dispatcher' && profile.dispatcher && hasResponsesChoices(profile.dispatcher))
        return responses(dispatcherSecrets(profile, options).resolve, read);
      if (role === 'summary' && profile.summary?.adapter === 'responses')
        return responses(summarySecrets(profile, options).resolve, read);
      return Promise.resolve(unchecked);
    },
  };
}

async function credentials(source: Source) {
  const values = await Promise.all(
    source.slots.map(async ({ slot, required }) => {
      const value = await Promise.resolve()
        .then(source.resolve(slot))
        .catch(() => undefined);
      if (required && !value) throw new Error('Catalog credential unavailable');
      return [slot, value] as const;
    }),
  );
  const snapshot = new Map(values);
  return {
    identity: digest.hash(JSON.stringify([source.endpoint, values])),
    resolve: ((slot: string) => async () => {
      const value = snapshot.get(slot);
      if (!value) throw new Error('Catalog credential unavailable');
      return value;
    }) satisfies SlotResolver,
  };
}

function catalogCache(get: Options['catalogGet']) {
  const entries = new Map<string, Entry>();
  return async (source: Source, read: CatalogRead) => {
    if (!read && !entries.size) return unchecked;
    const bound = await credentials(source).catch(() => undefined);
    if (!bound) return read ? unavailable : unchecked;
    const existing = entries.get(bound.identity);
    const now = Date.now();
    if (!read) return existing && existing.expires > now ? existing.result : unchecked;
    if (existing?.pending) return currentResult(existing.pending, source, bound.identity);
    if (read !== 'refresh' && existing && existing.expires > now) return existing.result;
    if (!existing && entries.size >= 32) entries.delete(entries.keys().next().value!);
    const entry: Entry = { result: unchecked, expires: 0 };
    entries.set(bound.identity, entry);
    entry.pending = requestCatalog(source.list, bound.resolve, get).then((result) => {
      delete entry.pending;
      entry.result = result;
      entry.expires = Date.now() + (result.status === 'ready' ? 300_000 : 15_000);
      return result;
    });
    return currentResult(entry.pending, source, bound.identity);
  };
}

async function currentResult(pending: Promise<CatalogResult>, source: Source, identity: string) {
  const result = await pending;
  const current = await credentials(source).catch(() => undefined);
  return current?.identity === identity ? result : unavailable;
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
