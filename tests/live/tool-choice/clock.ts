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

/** A part of the day that settles which half of it an hour of twelve means. */
const half = String.raw`am (?:morgen|nachmittag|abend)|[ap]\.?\s?m(?![\p{L}])|morgens|nachmittags|abends|in the (?:morning|afternoon|evening)`;

/** Hour and minute, or a full hour that is named as one, then perhaps its half of the day. */
const spoken = new RegExp(
  String.raw`(\d{1,2})(?:(?:\s*(?::|\.|h|uhr)\s*|\s+(?:oh\s+)?)(\d{1,2})(?!\d)(?:\s*uhr)?|\s*(?:uhr|o['’]clock)|(?=\s*[ap]\.?\s?m(?![\p{L}])))(?:\s*(${half}))?`,
  'gu',
);
const afternoon = /^(?:p|am (?:nachmittag|abend)|nachmittags|abends|in the (?:afternoon|evening))/;

/**
 * The minutes that a named time is off. An hour after 12 or with a part of the day is taken as
 * said, another one can be either half of the day.
 */
function minutesOff(match: RegExpMatchArray, wanted: number): number {
  const [, hours, minutes, part] = match;
  const hour = Number(hours);
  const exact = part !== undefined || hour > 12 || hour === 0;
  const said = hour <= 12 && part ? (hour % 12) + (afternoon.test(part) ? 12 : 0) : hour;
  const day = exact ? 1440 : 720;
  const off = Math.abs(said * 60 + Number(minutes ?? 0) - wanted) % day;
  return Math.min(off, day - off);
}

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
  const written = answer.toLowerCase().replace(word, (found) => String(words.get(found)));
  return [...written.matchAll(spoken)].some(
    (match) => minutesOff(match, hour * 60 + minute) <= toleranceMinutes,
  );
}
