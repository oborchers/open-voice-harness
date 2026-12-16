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
    cache(openAiModelsUrl, listOpenAiModels, secret, read);
  return {
    async forAdapter(definition: RegisteredLiveAdapter, read: CatalogRead) {
      const { descriptor, listModels } = definition;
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
        voice: await cache(endpoint, listModels.bind(definition), secret, read),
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

function catalogCache(get: Options['catalogGet']) {
  const entries = new Map<string, Entry>();
  return async (endpoint: string, list: List, resolve: SlotResolver, read: CatalogRead) => {
    if (!read && !entries.size) return unchecked;
    const secret = resolve('api_key');
    const key = await Promise.resolve()
      .then(secret)
      .catch(() => undefined);
    if (!key) return read ? unavailable : unchecked;
    const identity = digest.hash(JSON.stringify([endpoint, key]));
    const existing = entries.get(identity);
    const now = Date.now();
    if (!read) return existing && existing.expires > now ? existing.result : unchecked;
    if (existing?.pending) return currentResult(existing.pending, secret, key);
    if (read !== 'refresh' && existing && existing.expires > now) return existing.result;
    if (!existing && entries.size >= 32) entries.delete(entries.keys().next().value!);
    const entry: Entry = { result: unchecked, expires: 0 };
    entries.set(identity, entry);
    entry.pending = requestCatalog(list, key, get).then((result) => {
      delete entry.pending;
      entry.result = result;
      entry.expires = Date.now() + (result.status === 'ready' ? 300_000 : 15_000);
      return result;
    });
    return currentResult(entry.pending, secret, key);
  };
}

async function currentResult(
  pending: Promise<CatalogResult>,
  secret: ReturnType<SlotResolver>,
  requestedKey: string,
) {
  const result = await pending;
  return (await Promise.resolve()
    .then(secret)
    .catch(() => undefined)) === requestedKey
    ? result
    : unavailable;
}

async function requestCatalog(
  list: List,
  key: string,
  get: Options['catalogGet'],
): Promise<CatalogResult> {
  const signal = AbortSignal.timeout(2500);
  try {
    const models = await list({
      secret: () => () => key,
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
