/** The task that two flows disturb: the twelve months, one sentence each, and how they read back. */
import type { Utterance } from './cases';

type Language = Utterance['language'];

const monthNames = {
  de: [
    ...['januar', 'februar', 'märz', 'april', 'mai', 'juni'],
    ...['juli', 'august', 'september', 'oktober', 'november', 'dezember'],
  ],
  en: [
    ...['january', 'february', 'march', 'april', 'may', 'june'],
    ...['july', 'august', 'september', 'october', 'november', 'december'],
  ],
} as const;

/** April: far enough in that speech is running, far enough from the end to stop it. */
export const disturbedMonth = 3;

const ordinals = {
  de: ['erste', 'zweite', 'dritte', 'vierte', 'fünfte', 'sechste'].concat([
    'siebte',
    'achte',
    'neunte',
    'zehnte',
    'elfte',
    'zwölfte',
  ]),
  en: ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'].concat([
    'seventh',
    'eighth',
    'ninth',
    'tenth',
    'eleventh',
    'twelfth',
  ]),
};
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** The sentence that the task asks for, which the stand-in also says. */
export const monthSentence = (language: Language, index: number) =>
  language === 'de'
    ? `Der ${ordinals.de[index]} Monat ist der ${capital(monthNames.de[index]!)}.`
    : `The ${ordinals.en[index]} month is ${capital(monthNames.en[index]!)}.`;

export const monthTask = (language: Language): Utterance => ({
  id: `months-${language}`,
  language,
  prompt:
    language === 'de'
      ? 'Nenne alle zwölf Monate der Reihe nach, jeden in einem eigenen Satz, so: ' +
        'Der erste Monat ist der Januar. Hör nicht vorher auf.'
      : 'Name all twelve months in order, each in its own sentence, like this: ' +
        'The first month is January. Do not stop before the end.',
});

/** Spoken into the running answer. */
export const interjection = (language: Language): Utterance => ({
  id: `interject-${language}`,
  language,
  prompt:
    language === 'de'
      ? 'Stopp. Wie viel ist siebzehn plus fünfundzwanzig?'
      : 'Stop. What is seventeen plus twenty five?',
});

/** "may" is also a verb: transcribed in lower case, or at the start of a question or a wish. */
const verb = /(?<!\bis )\bmay\b|\bMay(?= (?:I|we|be|have|not)\b)/g;

/**
 * The months that a text names, in its order. A name said twice within one sentence counts once, a
 * sentence said twice counts twice.
 */
export function monthsIn(text: string, language: Language): number[] {
  const names: readonly string[] = monthNames[language];
  const read = language === 'en' ? text.replace(verb, '') : text;
  return read.split(/[.!?…]+/).flatMap((sentence) => {
    const words = sentence.toLowerCase().split(/[^\p{L}]+/u);
    const found = words.map((word) => names.indexOf(word)).filter((month) => month >= 0);
    return found.filter((month, i) => month !== found[i - 1]);
  });
}
