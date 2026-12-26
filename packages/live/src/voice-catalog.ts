import type {
  LiveAdapterDescriptor,
  LiveModelCatalogPorts,
  LiveSettingOption,
  LiveVoiceList,
} from '@ovh/core/contracts';
import { defaultVoice } from './default-voices';
import { geminiSpeechCodes } from './languages';
import {
  callVoiceLanguage,
  geminiVoiceLanguage,
  geminiVoicesUrl,
  listGeminiVoices,
  pickGeminiVoice,
  type GeminiVoice,
} from './gemini-voices';

/** What one read of a provider's voice list gave. */
export type VoiceRead =
  { status: 'ready'; voices: GeminiVoice[] } | { status: 'unavailable' | 'unchecked' };

/** The list of a provider that names more voices than its descriptor, read per language. */
export interface VoiceSource {
  endpoint: string;
  list(ports: LiveModelCatalogPorts, language: string): Promise<GeminiVoice[]>;
}

export function voiceSource(descriptor: LiveAdapterDescriptor): VoiceSource | undefined {
  if (descriptor.id !== 'gemini-live') return;
  return { endpoint: geminiVoicesUrl, list: listGeminiVoices };
}

/** The language whose provider list a call with these settings looks at, to read it in advance. */
export function voiceLanguageOfCall(
  descriptor: LiveAdapterDescriptor,
  voice: string | undefined,
  language: string | undefined,
): string | undefined {
  return voiceSource(descriptor) ? callVoiceLanguage(voice, language) : undefined;
}

// Google's list names the built-in voices under American English.
const builtInLanguage = 'en-US';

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

async function libraryList(
  descriptor: LiveAdapterDescriptor,
  configured: string | undefined,
  read: (language: string) => Promise<VoiceRead>,
) {
  const code = geminiVoiceLanguage(configured ?? 'en');
  const [asked, english] = await Promise.all([read(code), read(builtInLanguage)]);
  const listed = asked.status === 'ready' ? asked.voices : [];
  const local = builtIn(descriptor);
  const names = new Map(local.map((voice) => [voice.value.toLowerCase(), voice.value]));
  // A built-in voice keeps the ID that OVH sends today.
  const voices = listed.map((voice) =>
    shown({ ...voice, value: names.get(voice.value.toLowerCase()) ?? voice.value }),
  );
  const stated = english.status === 'ready' ? english.voices.map(shown) : [];
  const chosen = configured
    ? (defaultVoice(descriptor.id, configured) ?? pickGeminiVoice(listed, code))
    : undefined;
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
 * The voices of one adapter for a language, in one shape for every provider, and which one a call
 * takes without a choice. `configured` is undefined while no language is set.
 */
export async function voiceList(
  descriptor: LiveAdapterDescriptor,
  configured: string | undefined,
  read: (language: string) => Promise<VoiceRead>,
): Promise<LiveVoiceList> {
  const list = voiceSource(descriptor)
    ? await libraryList(descriptor, configured, read)
    : documentedList(descriptor, configured);
  return { adapter: descriptor.id, ...list };
}
