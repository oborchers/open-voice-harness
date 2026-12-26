/// <reference lib="esnext.temporal" />

const weekdays = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/** The zone that a client reported, as a known zone name. Anything else is the server's zone. */
export function callerZone(reported?: string): string {
  // The runtime also takes an offset such as +01:00, which is no zone name.
  if (reported && /^[A-Za-z]/.test(reported))
    try {
      return new Intl.DateTimeFormat('en', { timeZone: reported }).resolvedOptions().timeZone;
    } catch {
      // An unknown name falls back below.
    }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The time of an instant where the caller is, for a model. Data stays in UTC, so the sentence
 * after it says so.
 */
export function localTime(event: string, instant: string, zone: string): string {
  const local = Temporal.Instant.from(instant).toZonedDateTimeISO(zone);
  const time = local.toPlainTime().toString({ smallestUnit: 'minute' });
  const day = `${weekdays[local.dayOfWeek - 1]!}, ${local.toPlainDate().toString()}`;
  return `${event} on ${day} at ${time} local time of the caller (${zone}, UTC${local.offset}). Times in data are UTC, so convert them before you say them.`;
}
