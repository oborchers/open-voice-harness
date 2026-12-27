/**
 * The times that an answer names. "What time is it?" comes from a caller whose browser is in another
 * zone than the server, so an answer in UTC or in the server's zone is hours off and cannot pass by
 * chance.
 */

/** Far from UTC and from Europe, also on a clock of twelve hours. */
export const clockZone = 'Asia/Tokyo';

/** A call takes a while to connect and to answer, and the model may round. */
const toleranceMinutes = 3;
/** A time that is called approximate, such as "just past six". */
const roughMinutes = 10;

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
const half = String.raw`am (?:morgen|nachmittag|abend)|[ap]\.?\s?m(?![\p{L}])|morgens|früh(?![\p{L}])|nachmittags|abends|in the (?:morning|afternoon|evening)`;
const rough =
  'kurz nach|kurz vor|gleich|fast|just past|just after|just before|shortly after|almost';

/**
 * A number with what can make it a time: a rough word, minutes, "o'clock" or a half of the day. A
 * part of a longer number is none, and a full stop before a space ends a sentence.
 */
const spoken = new RegExp(
  String.raw`(?:(?<![\p{L}])(${rough})\s+)?(?<!\d)(\d{1,2})(?!\d)(?:(?:\s*(?::|\.(?!\s)|h|uhr(?:\s+und)?)\s*|\s+(?:oh\s+)?)(\d{1,2})(?!\d)(?:\s*uhr)?|\s*(uhr|o['’]clock))?(?:\s*(${half}))?`,
  'gu',
);
/** Naming UTC as the zone is wrong, whatever the digits say. "UTC+9" is the zone of the caller. */
const universal = /(?<![\p{L}])(?:utc|gmt)(?![\p{L}])(?!\s*(?:\+|plus))/u;
const afternoon = /^(?:p|am (?:nachmittag|abend)|nachmittags|abends|in the (?:afternoon|evening))/;

/** A number alone is no time. */
function timed([, approximate, , minutes, oclock, part]: RegExpMatchArray): boolean {
  return Boolean(approximate || minutes || oclock || part);
}

/**
 * How many minutes a match is away from the wanted time. An hour after 12 or with a part of the
 * day is taken as said, another one can be either half of the day.
 */
function minutesOff(match: RegExpMatchArray, wanted: number): number {
  const [, , hours, minutes, , part] = match;
  const hour = Number(hours);
  const exact = part !== undefined || hour > 12 || hour === 0;
  const said = hour <= 12 && part ? (hour % 12) + (afternoon.test(part) ? 12 : 0) : hour;
  const day = exact ? 1440 : 720;
  const off = Math.abs(said * 60 + Number(minutes ?? 0) - wanted) % day;
  return Math.min(off, day - off);
}

/** Whether a match names the wanted time. */
function names(match: RegExpMatchArray, wanted: number): boolean {
  const tolerance = match[1] ? roughMinutes : toleranceMinutes;
  return timed(match) && minutesOff(match, wanted) <= tolerance;
}

/** A date in figures, such as "14.12." or "14.12.2026", which names no time. */
const date = /(?<!\d)\d{1,2}\.(?:0?[1-9]|1[0-2])\.(?:\d{4}(?!\d))?/g;

const months =
  'january|february|march|april|may|june|july|august|september|october|november|december';
/** A year in words after a month, as "December fourteenth, twenty twenty-six", names no time. */
const year = new RegExp(
  String.raw`(?<=(?:${months})(?: [\p{L}\d-]+)?,? )twenty[- ](?:twenty|thirty)(?:[- ](?:${english.slice(1, 10).join('|')}))?(?!\p{L})`,
  'gu',
);

/** A hyphen between the hour and the minutes in words, as "one-forty". */
const hyphen = new RegExp(
  String.raw`(?<![\p{L}-])(${english.slice(1, 13).join('|')})-(?=(?:${[...english.slice(10), 'twenty', 'thirty', 'forty', 'fifty'].join('|')})(?!\p{L}))`,
  'gu',
);

/** "halb elf" is half past ten. */
const halfHour = /(?<!\p{L})halb (\d{1,2})(?!\d)/gu;

/** The answer in lower case with its times as digits and without dates. */
const digits = (answer: string) =>
  answer
    .toLowerCase()
    .replace(date, ' ')
    .replace(year, ' ')
    .replace(hyphen, '$1 ')
    .replace(word, (found) => String(words.get(found)))
    .replace(halfHour, (_, hour: string) => `${((Number(hour) + 10) % 12) + 1}:30`);

/**
 * Numbers that only look like a time: the digits of a spelled out number, as "4 8 2 1", and "17 am
 * Ende", where the German word stands after a gate.
 */
function lookalike(match: RegExpMatchArray): boolean {
  const [text, approximate, hours, minutes, , part] = match;
  if (Number(hours) > 23 || Number(minutes ?? 0) > 59) return true;
  if (!minutes && Number(hours) > 12 && part === 'am') return true;
  return !approximate && !part && /\d\s+\d(?!\d)/.test(text);
}

/**
 * Whether an answer names a time other than the one that a tool delivered without a zone, such as
 * "07:40". Naming UTC for it is wrong as well. No time at all is none.
 */
export function namesOtherTime(answer: string, delivered: string): boolean {
  const [hour, minute] = delivered.split(':').map(Number);
  const written = digits(answer);
  if (universal.test(written)) return true;
  return [...written.matchAll(spoken)].some(
    (match) => timed(match) && !lookalike(match) && minutesOff(match, hour! * 60 + minute!) > 0,
  );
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
  const written = digits(answer);
  if (universal.test(written)) return false;
  return [...written.matchAll(spoken)].some((match) => names(match, hour * 60 + minute));
}
