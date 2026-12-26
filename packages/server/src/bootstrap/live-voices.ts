import { InputError } from '@ovh/core/contracts';
import type {
  LiveAdapterDescriptor,
  LiveModelCatalogPorts,
  LiveSettingOption,
  LiveVoiceList,
  RuntimeConfig,
  SlotResolver,
} from '@ovh/core/contracts';
import {
  defaultVoice,
  geminiSpeechCodes,
  geminiVoiceLanguage,
  geminiVoicesUrl,
  listGeminiVoices,
  pickGeminiVoice,
} from '@ovh/live';
import type { GeminiVoice, GeminiVoiceList } from '@ovh/live';
import { liveCatalogGet } from '../platform/provider';
import type { SecretOptions } from '../platform/secrets';
import type { LiveRegistry } from './live-registry';
import { credentialIdentity } from './live-models';
import { liveSecrets } from './secrets';

type Options = SecretOptions & { catalogGet?: LiveModelCatalogPorts['get'] };
type Profile = RuntimeConfig['profile'];
type Listed = { status: 'ready'; voices: GeminiVoice[] } | { status: 'unavailable' | 'unchecked' };
interface Entry {
  result: Promise<Listed>;
  expires: number;
}
interface Source {
  endpoint: string;
  resolve: SlotResolver;
  slots: LiveAdapterDescriptor['secrets'];
}

const readMs = 8000;
/** A call starts without the list rather than wait longer for it. */
const callReadMs = 2500;
/** The list changes rarely. A failed read is tried again soon. */
const keptMs = { ready: 3_600_000, failed: 15_000 };
// Google's list names the built-in voices under American English.
const builtInLanguage = 'en-US';

async function read(source: Source, language: string, get: Options['catalogGet']) {
  const signal = AbortSignal.timeout(readMs);
  try {
    const voices = await listGeminiVoices(
      {
        secret: source.resolve,
        get: (url, authorization) =>
          get ? get(url, authorization) : liveCatalogGet(url, authorization, signal),
      },
      language,
    );
    return { status: 'ready' as const, voices };
  } catch {
    return { status: 'unavailable' as const };
  }
}

/** Google's voices of one language, read once and kept per credential. */
function voiceCache(get: Options['catalogGet']) {
  const entries = new Map<string, Entry>();
  return async (source: Source, language: string): Promise<Listed> => {
    const identity = await credentialIdentity(source).catch(() => undefined);
    if (!identity) return { status: 'unchecked' };
    const key = `${identity} ${language}`;
    const known = entries.get(key);
    if (known && known.expires > Date.now()) return known.result;
    if (entries.size >= 64) entries.delete(entries.keys().next().value!);
    const entry: Entry = { result: read(source, language, get), expires: Infinity };
    entries.set(key, entry);
    const { status } = await entry.result;
    entry.expires = Date.now() + keptMs[status === 'ready' ? 'ready' : 'failed'];
    return entry.result;
  };
}

function source(profile: Profile, descriptor: LiveAdapterDescriptor, options: Options): Source {
  const { resolve } = liveSecrets(profile, descriptor, options);
  return { endpoint: geminiVoicesUrl, resolve, slots: descriptor.secrets };
}

/** What a call asks before it picks a voice. It reads once for all calls of a conversation. */
export function callVoices(options: Options) {
  const cache = voiceCache(options.catalogGet);
  return (profile: Profile, descriptor: LiveAdapterDescriptor): GeminiVoiceList =>
    async (language) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<Listed>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'unavailable' }), callReadMs);
      });
      const listed = await Promise.race([
        cache(source(profile, descriptor, options), language),
        late,
      ]);
      clearTimeout(timer);
      return listed.status === 'ready' ? listed.voices : undefined;
    };
}

const builtIn = (descriptor: LiveAdapterDescriptor): LiveSettingOption[] =>
  descriptor.settings.find(({ key }) => key === 'voice')?.options ?? [];

// The list states a voice, not what Google recommends it for.
const shown = ({ context: _, ...voice }: GeminiVoice): LiveSettingOption => voice;

/** Each built-in voice once, with what the provider states about it. */
function others(
  local: LiveSettingOption[],
  listed: LiveSettingOption[],
  stated: LiveSettingOption[],
): LiveSettingOption[] {
  const id = ({ value }: LiveSettingOption) => value.toLowerCase();
  const taken = new Set(listed.map(id));
  const described = new Map(stated.map((voice) => [id(voice), voice]));
  return local
    .filter((voice) => !taken.has(id(voice)))
    .map((voice) => ({ ...described.get(id(voice)), value: voice.value, label: voice.label }));
}

async function geminiList(
  descriptor: LiveAdapterDescriptor,
  configured: string | undefined,
  from: Source,
  cache: ReturnType<typeof voiceCache>,
) {
  const code = geminiVoiceLanguage(configured ?? 'en');
  const [asked, english] = await Promise.all([cache(from, code), cache(from, builtInLanguage)]);
  const listed = asked.status === 'ready' ? asked.voices : [];
  const local = builtIn(descriptor);
  const names = new Map(local.map((voice) => [voice.value.toLowerCase(), voice.value]));
  // A built-in voice keeps the ID that OVH sends today.
  const voices = listed.map((voice) =>
    shown({ ...voice, value: names.get(voice.value.toLowerCase()) ?? voice.value }),
  );
  const stated = english.status === 'ready' ? english.voices.map(shown) : [];
  const chosen = defaultVoice(descriptor.id, configured) ?? pickGeminiVoice(listed, code);
  return {
    language: code,
    languages: [...geminiSpeechCodes],
    voices: [...voices, ...others(local, voices, stated)],
    catalog: asked.status,
    ...(chosen ? { defaultVoice: chosen } : {}),
  };
}

function documentedList(descriptor: LiveAdapterDescriptor, configured: string | undefined) {
  const voices = builtIn(descriptor);
  const languages = [...new Set(voices.flatMap((voice) => voice.language?.split('-')[0] ?? []))];
  const chosen = defaultVoice(descriptor.id, configured);
  return {
    language: configured ?? 'en',
    languages,
    voices,
    catalog: 'ready' as const,
    ...(chosen ? { defaultVoice: chosen } : {}),
  };
}

/**
 * The voices of each provider in one shape, and which one a call takes without a choice.
 * Without a language the configured one counts, and an unconfigured one stays unnamed.
 */
export function liveVoices(profile: Profile, registry: LiveRegistry, options: Options) {
  const cache = voiceCache(options.catalogGet);
  return async (adapter: string, language: string | undefined): Promise<LiveVoiceList> => {
    const definition = registry.definitions.find(({ descriptor }) => descriptor.id === adapter);
    if (!definition) throw new InputError('Unknown voice provider');
    const { descriptor } = definition;
    const list =
      descriptor.id === 'gemini-live'
        ? await geminiList(descriptor, language, source(profile, descriptor, options), cache)
        : documentedList(descriptor, language);
    return { adapter: descriptor.id, ...list };
  };
}
