const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export function inboxTime(time: string) {
  return dateTime.format(new Date(time));
}
