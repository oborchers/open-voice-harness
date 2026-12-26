import type { LiveAdapterDescriptor } from '@ovh/core/contracts';

type Field = LiveAdapterDescriptor['settings'][number];
export type VoiceOption = NonNullable<Field['options']>[number];

/** The provider default: no voice is sent. */
export const providerDefault = 'default';
// A few providers name a language by its three-letter code.
const aliases: Record<string, string> = { zh: 'cmn', cmn: 'cmn', yue: 'yue' };

/** The language part of a BCP-47 tag, so that `de-AT` and `de` meet. */
export function baseLanguage(tag: string | undefined): string | undefined {
  const base = tag?.trim().toLowerCase().split(/[-_]/)[0];
  return base ? (aliases[base] ?? base) : undefined;
}

// "English (United States)" beside "German (Germany)", not "American English".
const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' });
/** The English name of a language tag, or the tag itself when it has none. */
export function languageName(tag: string): string {
  try {
    return names.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** A voice with its accent, as shown in a field: "Halo · British". */
function voiceLabel(voice: VoiceOption): string {
  return voice.accent ? `${voice.label} · ${voice.accent}` : voice.label;
}

/**
 * What a list says under the name: the language, the accent and the provider's description. The
 * language that the list is already headed with is left out.
 */
export function voiceDetail(
  { language, accent, description }: VoiceOption,
  heading?: string,
): string {
  const named = language?.toLowerCase() === heading?.toLowerCase() ? undefined : language;
  return [named && languageName(named), accent, description].filter(Boolean).join(' · ');
}

/** The entry of a list of languages that stands for the call language. */
export function listLanguage(languages: readonly string[], wanted: string): string {
  const tag = wanted.toLowerCase();
  return (
    languages.find((entry) => entry.toLowerCase() === tag) ??
    languages.find((entry) => baseLanguage(entry) === baseLanguage(wanted)) ??
    wanted
  );
}

const matches = (voice: VoiceOption, search: string) => {
  const text = `${voice.label} ${voice.value} ${voiceDetail(voice)}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
};

export interface VoiceGroups {
  recommended: VoiceOption[];
  others: VoiceOption[];
}

const groupName = (voice: VoiceOption) =>
  voice.language ? languageName(voice.language.split(/[-_]/)[0]!) : '';

/** By language name, voices without a language last. */
function byLanguage(a: VoiceOption, b: VoiceOption): number {
  if (!a.language || !b.language) return Number(!a.language) - Number(!b.language);
  return groupName(a).localeCompare(groupName(b));
}

/**
 * The voices documented for a language come first, its own region ahead of the others. The rest
 * follows by language name. A voice keeps its provider order inside one language.
 */
export function voiceGroups(
  voices: readonly VoiceOption[],
  language: string,
  search = '',
): VoiceGroups {
  const wanted = baseLanguage(language);
  const found = voices.filter((voice) => matches(voice, search));
  const region = (voice: VoiceOption) =>
    voice.language?.toLowerCase() === language.toLowerCase() ? 0 : 1;
  return {
    recommended: found
      .filter((voice) => baseLanguage(voice.language) === wanted)
      .sort((a, b) => region(a) - region(b)),
    others: found.filter((voice) => baseLanguage(voice.language) !== wanted).sort(byLanguage),
  };
}

/** The closed field shows the voice with its language, so the choice reads without the list. */
export function voiceSummary(
  voices: readonly VoiceOption[],
  current: string | undefined,
): string | undefined {
  if (!current) return undefined;
  const voice = voices.find((entry) => entry.value === current);
  if (!voice) return current;
  const language = voice.language ? languageName(voice.language.split(/[-_]/)[0]!) : undefined;
  return [voiceLabel(voice), language].filter(Boolean).join(' · ');
}

/** The first entry of a list: what a cleared choice falls back to. */
function defaultLabel(profileDefault: string | undefined, fallback = 'Default') {
  return profileDefault ? `Profile default (${profileDefault})` : fallback;
}

const pauses = [
  { value: 'low', label: 'Longer pause' },
  { value: 'medium', label: 'Medium pause' },
  { value: 'high', label: 'Shorter pause' },
];

/** What each speech eagerness value does, in words about the pause before the model replies. */
export function eagernessChoices(profileDefault?: string) {
  const named = pauses.find((pause) => pause.value === profileDefault)?.label ?? profileDefault;
  return [{ value: providerDefault, label: defaultLabel(named, 'Default (medium)') }, ...pauses];
}
