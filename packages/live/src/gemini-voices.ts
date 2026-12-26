import type { LiveModelCatalogPorts, ProviderVoice, ProviderVoices } from '@ovh/core/contracts';
import { object } from './protocol';
import { defaultVoice } from './default-voices';
import { geminiSpeechCodes } from './languages';

/** A library voice as Google lists it. `context` names what Google recommends it for. */
export type GeminiVoice = ProviderVoice;

export const geminiVoicesUrl = 'https://generativelanguage.googleapis.com/v1beta/voices';

/** The region that a language without one stands for, because Google's list needs a region. */
const regions: Record<string, string> = { en: 'en-US', es: 'es-ES', fr: 'fr-FR', pt: 'pt-BR' };

export function geminiVoiceLanguage(language: string): string {
  const wanted = language.toLowerCase();
  const base = wanted.split('-')[0]!;
  const exact = geminiSpeechCodes.find((code) => code.toLowerCase() === wanted);
  if (exact) return exact;
  // Another region of a language that Google names stays as asked.
  if (wanted !== base) return language;
  const first = geminiSpeechCodes.find((code) => code.toLowerCase().startsWith(`${base}-`));
  return regions[base] ?? first ?? language;
}

/**
 * The voice of a language without a fixed one: the first voice of the same language and region that
 * Google recommends for "Conversational / Edu", by ID, or else the first by ID.
 */
export function pickGeminiVoice(
  voices: readonly GeminiVoice[],
  language: string,
): string | undefined {
  const same = voices
    .filter((voice) => voice.language?.toLowerCase() === language.toLowerCase())
    .sort((a, b) => a.value.localeCompare(b.value, 'en', { numeric: true }));
  const talking = same.find((voice) =>
    voice.context?.split('|').some((part) => part.trim() === 'Conversational / Edu'),
  );
  return (talking ?? same[0])?.value;
}

// A library voice names its language and region first. Built-in and own voices do not.
const libraryId = /^([a-z]{2,3})-([a-z]{2})-/;

export interface CallVoice {
  voice?: string;
  /** The library voice that Google no longer lists and that `voice` stands in for. */
  replaced?: string;
}

const only = (voice: string | undefined): CallVoice => (voice ? { voice } : {});

/** The voice itself where Google still lists it, else another of the same language. */
function listedVoice(
  list: readonly GeminiVoice[],
  wanted: string | undefined,
  language: string,
): CallVoice {
  if (!list.length) return only(wanted);
  if (!wanted) return only(pickGeminiVoice(list, language));
  const listed = (id: string | undefined) => list.some((voice) => voice.value === id);
  if (listed(wanted)) return { voice: wanted };
  const fixed = defaultVoice('gemini-live', language);
  const next = listed(fixed) ? fixed : pickGeminiVoice(list, language);
  return next ? { voice: next, replaced: wanted } : { voice: wanted };
}

/**
 * The language whose list a call with this voice looks at: the one of a library voice, or the call
 * language where the voice is still to be picked. Undefined where no list matters.
 */
export function callVoiceLanguage(
  chosen: string | undefined,
  language: string | undefined,
): string | undefined {
  const wanted = chosen ?? defaultVoice('gemini-live', language);
  // Built-in and own voices are not in the library.
  if (!wanted) return language === undefined ? undefined : geminiVoiceLanguage(language);
  const library = libraryId.exec(wanted);
  return library ? `${library[1]}-${library[2]!.toUpperCase()}` : undefined;
}

/**
 * The voice of one call. A voice that is already decided never waits for Google: a library voice is
 * checked against the kept list only, and replaced when that list no longer names it. Only a voice
 * that is still to be picked waits briefly for the list. The answer comes at once where no list
 * matters.
 */
export function geminiCallVoice(
  chosen: string | undefined,
  language: string | undefined,
  voices: ProviderVoices | undefined,
): CallVoice | Promise<CallVoice> {
  const wanted = chosen ?? defaultVoice('gemini-live', language);
  const code = callVoiceLanguage(chosen, language);
  if (!voices || !code) return only(wanted);
  const list = wanted ? voices.known(code) : voices.read(code);
  return list.then((kept) => (kept ? listedVoice(kept, wanted, code) : only(wanted)));
}

/**
 * What to do after Google refused to start a call with this voice. Undefined unless a fresh list
 * shows that it no longer offers it. Without `replaced` there is no other voice to take.
 */
export async function refusedVoice(
  voice: string | undefined,
  voices: ProviderVoices | undefined,
): Promise<CallVoice | undefined> {
  const code = voice ? callVoiceLanguage(voice, undefined) : undefined;
  if (!code || !voices) return;
  const list = await voices.read(code, true);
  if (!list || list.some(({ value }) => value === voice)) return;
  const next = listedVoice(list, voice, code);
  return next.replaced ? next : {};
}

const stated = [
  ['language_code', 'language'],
  ['accent', 'accent'],
  ['description', 'description'],
  ['context', 'context'],
] as const;

function geminiVoice(row: unknown): GeminiVoice | undefined {
  const voice = object(row);
  const id = voice['id'];
  if (typeof id !== 'string' || !id) return;
  const name = voice['display_name'];
  const described: GeminiVoice = {
    value: id,
    label: typeof name === 'string' && name ? name : id,
  };
  for (const [from, to] of stated) {
    const value = voice[from];
    if (typeof value === 'string' && value) described[to] = value;
  }
  return described;
}

/**
 * Google's prebuilt voices of one language. Its list takes a code with a region only, such as
 * `de-DE`: a bare `de` matches nothing.
 */
export async function listGeminiVoices(
  ports: LiveModelCatalogPorts,
  language: string,
): Promise<GeminiVoice[]> {
  const authorization = { header: 'x-goog-api-key', secret: ports.secret('api_key') };
  const url = new URL(geminiVoicesUrl);
  url.searchParams.set('type', 'prebuilt');
  url.searchParams.set('language_code', language);
  url.searchParams.set('page_size', '1000');
  const voices: GeminiVoice[] = [];
  const tokens = new Set<string>();
  for (;;) {
    const page = object(await ports.get(url.href, authorization));
    const rows = page['voices'] ?? [];
    if (!Array.isArray(rows)) throw new Error('Invalid Gemini voice list');
    voices.push(...rows.flatMap((row) => geminiVoice(row) ?? []));
    const token = page['next_page_token'];
    if (typeof token !== 'string' || !token) return voices;
    if (tokens.has(token)) throw new Error('Repeated Gemini voice page');
    tokens.add(token);
    url.searchParams.set('page_token', token);
  }
}
