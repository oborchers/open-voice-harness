import { InputError } from '@ovh/core/contracts';
import type {
  LiveAdapterDescriptor,
  LiveAdapterPorts,
  LiveModelCatalogPorts,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { voiceList, voiceSource } from '@ovh/live';
import type { VoiceRead, VoiceSource } from '@ovh/live';
import { liveCatalogGet } from '../platform/provider';
import type { SecretOptions } from '../platform/secrets';
import type { LiveRegistry } from './live-registry';
import { credentialIdentity } from './live-models';
import { liveSecrets } from './secrets';

type Options = SecretOptions & { catalogGet?: LiveModelCatalogPorts['get'] };
type Profile = RuntimeConfig['profile'];
interface Entry {
  result: Promise<VoiceRead>;
  expires: number;
}

const readMs = 8000;
/** A call starts without the list rather than wait longer for it. */
const callReadMs = 2500;
/** The list changes rarely. A failed read is tried again soon. */
const keptMs = { ready: 3_600_000, failed: 15_000 };

/** A provider's voices of one language, read once and kept per credential. */
function voiceCache(options: Options) {
  const entries = new Map<string, Entry>();
  const get = options.catalogGet;
  const read = async (
    source: VoiceSource,
    secret: LiveModelCatalogPorts['secret'],
    language: string,
  ): Promise<VoiceRead> => {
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
  };
  return async (
    profile: Profile,
    descriptor: LiveAdapterDescriptor,
    language: string,
  ): Promise<VoiceRead> => {
    const source = voiceSource(descriptor);
    if (!source) return { status: 'unchecked' };
    const { resolve } = liveSecrets(profile, descriptor, options);
    const identity = await credentialIdentity({
      endpoint: source.endpoint,
      resolve,
      slots: descriptor.secrets,
    }).catch(() => undefined);
    if (!identity) return { status: 'unchecked' };
    const key = `${identity} ${language}`;
    const known = entries.get(key);
    if (known && known.expires > Date.now()) return known.result;
    if (entries.size >= 64) entries.delete(entries.keys().next().value!);
    const entry: Entry = { result: read(source, resolve, language), expires: Infinity };
    entries.set(key, entry);
    const { status } = await entry.result;
    entry.expires = Date.now() + keptMs[status === 'ready' ? 'ready' : 'failed'];
    return entry.result;
  };
}

async function within(work: Promise<VoiceRead>, ms: number): Promise<VoiceRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<VoiceRead>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'unavailable' }), ms);
  });
  const read = await Promise.race([work, late]);
  clearTimeout(timer);
  return read;
}

/** What a call asks before it picks a voice. It reads once for all calls of a conversation. */
export function callVoices(options: Options) {
  const cache = voiceCache(options);
  return (profile: Profile, descriptor: LiveAdapterDescriptor): LiveAdapterPorts['voices'] => {
    if (!voiceSource(descriptor)) return;
    return async (language) => {
      const read = await within(cache(profile, descriptor, language), callReadMs);
      return read.status === 'ready' ? read.voices : undefined;
    };
  };
}

/**
 * The voices of each provider for the settings page. Without a language the configured one counts,
 * and an unconfigured one stays unnamed.
 */
export function liveVoices(profile: Profile, registry: LiveRegistry, options: Options) {
  const cache = voiceCache(options);
  return async (adapter: string, language: string | undefined) => {
    const definition = registry.definitions.find(({ descriptor }) => descriptor.id === adapter);
    if (!definition) throw new InputError('Unknown voice provider');
    const { descriptor } = definition;
    return voiceList(descriptor, language, (code) => cache(profile, descriptor, code));
  };
}
