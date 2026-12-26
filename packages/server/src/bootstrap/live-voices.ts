import { InputError } from '@ovh/core/contracts';
import type {
  LiveAdapterDescriptor,
  LiveModelCatalogPorts,
  ProviderVoices,
  RuntimeConfig,
  SlotResolver,
} from '@ovh/core/contracts';
import { voiceList, voiceSource } from '@ovh/live';
import type { VoiceRead, VoiceSource } from '@ovh/live';
import { liveCatalogGet } from '../platform/provider';
import type { SecretOptions } from '../platform/secrets';
import type { LiveRegistry } from './live-registry';
import { credentialIdentity } from './live-models';
import { liveSecrets } from './secrets';

type Profile = RuntimeConfig['profile'];
type Listed = Extract<VoiceRead, { status: 'ready' }>['voices'];
interface Entry {
  /** The last list that was read, however old. */
  voices?: Listed;
  result?: VoiceRead;
  pending?: Promise<VoiceRead> | undefined;
  expires: number;
}
/** Which voices to ask for: a provider's list, one language and the credential that reads it. */
export interface VoiceRequest {
  profile: Profile;
  descriptor: LiveAdapterDescriptor;
  secrets: SecretOptions;
  language: string;
}

const readMs = 8000;
/** A call that needs the list to pick a voice does not wait longer for it. */
const callReadMs = 1500;
/** The list changes rarely. A failed read is tried again soon. */
const keptMs = { ready: 3_600_000, failed: 15_000 };

async function readList(
  source: VoiceSource,
  secret: SlotResolver,
  language: string,
  get: LiveModelCatalogPorts['get'] | undefined,
): Promise<VoiceRead> {
  const signal = AbortSignal.timeout(readMs);
  try {
    const ports: LiveModelCatalogPorts = {
      secret,
      get: (url, authorization) =>
        get ? get(url, authorization) : liveCatalogGet(url, authorization, signal),
    };
    return { status: 'ready', voices: await source.list(ports, language) };
  } catch {
    return { status: 'unavailable' };
  }
}

/** Starts a read unless one runs, and keeps what it gives. */
function refresh(entry: Entry, start: () => Promise<VoiceRead>): Promise<VoiceRead> {
  entry.pending ??= start().then((result) => {
    entry.pending = undefined;
    entry.result = result;
    entry.expires = Date.now() + keptMs[result.status === 'ready' ? 'ready' : 'failed'];
    if (result.status === 'ready') entry.voices = result.voices;
    return result;
  });
  return entry.pending;
}

/**
 * The provider voice lists of the whole server, kept per credential and language. Settings pages
 * and calls share it, so one read serves them all.
 */
export function createVoiceCache(get?: LiveModelCatalogPorts['get']) {
  const entries = new Map<string, Entry>();
  async function find({ profile, descriptor, secrets, language }: VoiceRequest) {
    const source = voiceSource(descriptor);
    if (!source) return;
    const { resolve } = liveSecrets(profile, descriptor, secrets);
    const identity = await credentialIdentity({
      endpoint: source.endpoint,
      resolve,
      slots: descriptor.secrets,
    }).catch(() => undefined);
    if (!identity) return;
    const key = `${identity} ${language}`;
    let entry = entries.get(key);
    if (!entry) {
      if (entries.size >= 64) entries.delete(entries.keys().next().value!);
      entries.set(key, (entry = { expires: 0 }));
    }
    return { entry, start: () => readList(source, resolve, language, get) };
  }
  return {
    /** The list, read when the kept one is old. It waits for the provider. */
    async read(request: VoiceRequest, fresh = false): Promise<VoiceRead> {
      const found = await find(request);
      if (!found) return { status: 'unchecked' };
      const { entry, start } = found;
      if (!fresh && entry.result && entry.expires > Date.now()) return entry.result;
      return refresh(entry, start);
    },
    /** What is kept, without waiting for the provider. An old or missing list is read for next time. */
    async known(request: VoiceRequest): Promise<Listed | undefined> {
      const found = await find(request);
      if (!found) return;
      const { entry, start } = found;
      if (entry.expires <= Date.now()) void refresh(entry, start);
      return entry.voices;
    },
  };
}
export type VoiceCache = ReturnType<typeof createVoiceCache>;

async function within(work: Promise<VoiceRead>, ms: number): Promise<VoiceRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<VoiceRead>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'unavailable' }), ms);
  });
  const read = await Promise.race([work, late]);
  clearTimeout(timer);
  return read;
}

/** What a call asks about voices. Only a provider with a list of its own answers. */
export function callVoices(
  cache: VoiceCache,
  profile: Profile,
  descriptor: LiveAdapterDescriptor,
  secrets: SecretOptions,
): ProviderVoices | undefined {
  if (!voiceSource(descriptor)) return;
  const request = (language: string) => ({ profile, descriptor, secrets, language });
  return {
    known: (language) => cache.known(request(language)),
    async read(language, fresh = false) {
      const kept = fresh ? undefined : await cache.known(request(language));
      if (kept) return kept;
      const read = await within(cache.read(request(language), fresh), callReadMs);
      return read.status === 'ready' ? read.voices : undefined;
    },
  };
}

/**
 * The voices of each provider for the settings page. Without a language the configured one counts,
 * and an unconfigured one stays unnamed.
 */
export function liveVoices(
  cache: VoiceCache,
  profile: Profile,
  registry: LiveRegistry,
  secrets: SecretOptions,
) {
  return async (adapter: string, language: string | undefined) => {
    const definition = registry.definitions.find(({ descriptor }) => descriptor.id === adapter);
    if (!definition) throw new InputError('Unknown voice provider');
    const { descriptor } = definition;
    return voiceList(descriptor, language, (code) =>
      cache.read({ profile, descriptor, secrets, language: code }),
    );
  };
}
