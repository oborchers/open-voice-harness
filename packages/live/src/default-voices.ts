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
 * The fixed voice of a configured language, or undefined where there is none. German Gemini calls
 * use a voice that was chosen by ear. Every other Gemini language follows the rule in
 * `pickGeminiVoice`. Without a configured language the provider decides.
 */
export function defaultVoice(adapter: string, language: string | undefined): string | undefined {
  if (language === undefined) return;
  const tag = language.toLowerCase();
  const base = tag.split('-')[0]!;
  if (adapter === 'gemini-live') return base === 'de' ? 'de-de-assistant-5' : undefined;
  if (adapter !== 'gpt-live') return;
  return gptDefaults[tag] ?? gptDefaults[base];
}
