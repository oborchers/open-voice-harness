import type { LiveAdapterDescriptor } from '@ovh/core/contracts';

type Field = LiveAdapterDescriptor['settings'][number];
export type VoiceOption = NonNullable<Field['options']>[number];

/** One group of voices that share a language. A key of `other` holds voices without one. */
export interface VoiceGroup {
  key: string;
  heading: string;
  /** The group of the call language, which comes first. */
  callLanguage: boolean;
  voices: VoiceOption[];
}

/** The provider default: no voice is sent. */
export const providerDefault = 'default';
/** A voice ID that the list does not name, such as `voice_...` from Settings. */
export const customKey = 'custom';

// A few providers name a language by its three-letter code.
const aliases: Record<string, string> = { zh: 'cmn', cmn: 'cmn', yue: 'yue' };

/** The language part of a BCP-47 tag, so that `de-AT` and `de` meet. */
export function baseLanguage(tag: string | undefined): string | undefined {
  const base = tag?.trim().toLowerCase().split(/[-_]/)[0];
  return base ? (aliases[base] ?? base) : undefined;
}

const names = new Intl.DisplayNames(['en'], { type: 'language' });
/** The English name of a language tag, or the tag itself when it has none. */
export function languageName(tag: string): string {
  try {
    return names.of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** A voice with its accent, as shown in the list: "Halo · British". */
export function voiceLabel(voice: VoiceOption): string {
  return voice.accent ? `${voice.label} · ${voice.accent}` : voice.label;
}

/**
 * Voices of the call language first, then the other languages by name, then the voices without
 * a language. A voice keeps its provider order inside its group. An unknown call language
 * leaves no group first.
 */
export function groupVoices(
  voices: readonly VoiceOption[],
  callLanguage: string | undefined,
): VoiceGroup[] {
  const wanted = baseLanguage(callLanguage);
  const groups = new Map<string, VoiceGroup>();
  for (const voice of voices) {
    const base = baseLanguage(voice.language);
    const key = base ?? 'other';
    const group = groups.get(key) ?? {
      key,
      heading: base ? languageName(voice.language!.split(/[-_]/)[0]!) : 'Language not stated',
      callLanguage: base !== undefined && base === wanted,
      voices: [],
    };
    group.voices.push(voice);
    groups.set(key, group);
  }
  const rank = (group: VoiceGroup) => (group.callLanguage ? 0 : group.key === 'other' ? 2 : 1);
  return [...groups.values()].sort(
    (a, b) => rank(a) - rank(b) || a.heading.localeCompare(b.heading),
  );
}

/** The voices in the order of their groups, for a list that cannot show group headings. */
export function orderedVoices(
  voices: readonly VoiceOption[],
  callLanguage: string | undefined,
): VoiceOption[] {
  return groupVoices(voices, callLanguage).flatMap((group) => group.voices);
}

export interface VoiceChoice {
  value: string;
  label: string;
  group?: string;
}

/**
 * The options of the voice list. The provider default stays selectable, and a voice ID that the
 * list does not name stays visible as its own choice instead of being dropped.
 */
export function voiceChoices(
  voices: readonly VoiceOption[],
  callLanguage: string | undefined,
  current: string | undefined,
  profileDefault?: string,
): VoiceChoice[] {
  const known = current !== undefined && voices.some((voice) => voice.value === current);
  return [
    { value: providerDefault, label: defaultLabel(profileDefault) },
    ...(current && !known ? [{ value: current, label: current, group: 'Custom voice' }] : []),
    ...groupVoices(voices, callLanguage).flatMap((group) =>
      group.voices.map((voice) => ({
        value: voice.value,
        label: voiceLabel(voice),
        group: group.callLanguage ? `${group.heading} (call language)` : group.heading,
      })),
    ),
  ];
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
export function defaultLabel(profileDefault: string | undefined, fallback = 'Provider default') {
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
  return [
    { value: providerDefault, label: defaultLabel(named, 'Provider default (medium)') },
    ...pauses,
  ];
}
