// Documented voices by language: https://developers.openai.com/api/docs/guides/live-conversations
const gptDefaults: Record<string, string> = {
  ar: 'yomna',
  cmn: 'tanyang',
  de: 'juni',
  en: 'gleam',
  'en-au': 'pearl',
  'en-gb': 'halo',
  'en-ie': 'stone',
  'en-ph': 'beacon',
  es: 'senda',
  'es-ar': 'hornero',
  'es-mx': 'destello',
  fr: 'brise',
  hi: 'nira',
  ja: 'shida',
  ko: 'noeul',
  pt: 'tempo',
  tr: 'yaz',
  zh: 'tanyang',
};

/**
 * The fixed voice of a language, or undefined where there is none. German Gemini calls use a voice
 * that was chosen by ear. Without a configured language Gemini keeps the voice OVH has always used.
 * Every other Gemini language follows the rule in `pickGeminiVoice`.
 */
export function defaultVoice(adapter: string, language: string | undefined): string | undefined {
  const tag = language?.toLowerCase();
  const base = tag?.split('-')[0];
  if (adapter === 'gemini-live') {
    if (tag === undefined) return 'Kore';
    return base === 'de' ? 'de-de-assistant-5' : undefined;
  }
  if (adapter !== 'gpt-live' || tag === undefined) return;
  return gptDefaults[tag] ?? gptDefaults[base!];
}
