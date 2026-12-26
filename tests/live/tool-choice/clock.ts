/**
 * "What time is it?" from a caller whose browser is in another zone than the server. An answer in
 * UTC or in the server's zone is hours off, so it cannot pass by chance.
 */

/** Far from UTC and from Europe, also on a clock of twelve hours. */
export const clockZone = 'Asia/Tokyo';

/** A call takes a while to connect and to answer, and the model may round. */
const toleranceMinutes = 3;

const english = [
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'],
  ...['eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen'],
  'nineteen',
];
const german = [
  ...['null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn'],
  ...['elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn'],
  'neunzehn',
];

/** The number words of both languages up to 59, as a transcription may write a time. */
function numberWords(): Map<string, number> {
  const words = new Map<string, number>([['ein', 1]]);
  english.forEach((word, value) => words.set(word, value));
  german.forEach((word, value) => words.set(word, value));
  const tens = [
    ['twenty', 'zwanzig'],
    ['thirty', 'dreißig'],
    ['forty', 'vierzig'],
    ['fifty', 'fünfzig'],
  ] as const;
  tens.forEach(([en, de], index) => {
    const ten = (index + 2) * 10;
    words.set(en, ten).set(de, ten);
    for (let unit = 1; unit < 10; unit++) {
      words.set(`${en}-${english[unit]!}`, ten + unit).set(`${en} ${english[unit]!}`, ten + unit);
      words.set(`${unit === 1 ? 'ein' : german[unit]!}und${de}`, ten + unit);
    }
  });
  return words;
}
const words = numberWords();
// The longest first, so "twenty one" is read before "twenty".
const word = new RegExp(
  `(?<!\\p{L})(?:${[...words.keys()].sort((a, b) => b.length - a.length).join('|')})(?!\\p{L})`,
  'gu',
);

/** Hour and minute, or a full hour that is named as one. */
const spoken =
  /(\d{1,2})(?:\s*(?::|\.|h|uhr)\s*|\s+(?:oh\s+)?)(\d{1,2})(?!\d)|(\d{1,2})\s*(?:uhr|o['’]clock)/g;

/** The minutes on a clock of twelve hours, so that 4 pm and 16 Uhr read alike. */
const onDial = (hour: number, minute: number) => (hour % 12) * 60 + minute;

function inZone(zone: string, at: Date): { hour: number; minute: number } {
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(at)
    .split(':')
    .map(Number);
  return { hour: hour!, minute: minute! };
}

/** The time there as a model would write it. */
export function clockTime(zone: string, at = new Date()): string {
  const { hour, minute } = inZone(zone, at);
  return `${hour}:${String(minute).padStart(2, '0')}`;
}

/** Whether an answer names the time that it is in the zone. */
export function saysTime(answer: string, zone: string, at = new Date()): boolean {
  const { hour, minute } = inZone(zone, at);
  const wanted = onDial(hour, minute);
  const written = answer.toLowerCase().replace(word, (found) => String(words.get(found)));
  return [...written.matchAll(spoken)].some((match) => {
    const [, hours, minutes, fullHour] = match;
    const value = onDial(Number(hours ?? fullHour), Number(minutes ?? 0));
    const off = Math.abs(value - wanted);
    return Math.min(off, 720 - off) <= toleranceMinutes;
  });
}
