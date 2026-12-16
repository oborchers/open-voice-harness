const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export function inboxTime(time: string) {
  return dateTime.format(new Date(time));
}

/** Conversation starts need seconds (and recorded fractions) to distinguish nearby origins. */
export function inboxStartTime(time: string) {
  const value = new Date(time);
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    ...(value.getMilliseconds() && { fractionalSecondDigits: 3 as const }),
  }).format(value);
}
