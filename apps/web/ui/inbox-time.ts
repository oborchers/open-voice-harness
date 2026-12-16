import type { InboxItem } from '@ovh/core/contracts';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const seconds = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const fractions = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
});
export type OriginPrecision = 'minute' | 'second' | 'fraction';
export function inboxTime(time: string) {
  return dateTime.format(new Date(time));
}
export function inboxStartTime(time: string, precision: OriginPrecision = 'minute') {
  const format = precision === 'minute' ? dateTime : precision === 'second' ? seconds : fractions;
  return format.format(new Date(time));
}

/** Refine only conflicting labels for different origins in the loaded inbox excerpt. */
export function originPrecision(item: InboxItem, items: InboxItem[]): OriginPrecision {
  const origin = item.origin;
  const peers = items.filter(
    ({ origin: other }) =>
      other.conversationId !== origin.conversationId &&
      (other.untitled ? 'Untitled conversation' : other.title) ===
        (origin.untitled ? 'Untitled conversation' : origin.title) &&
      inboxTime(other.createdAt) === inboxTime(origin.createdAt),
  );
  if (!peers.length) return 'minute';
  return peers.some(
    ({ origin: other }) =>
      inboxStartTime(other.createdAt, 'second') === inboxStartTime(origin.createdAt, 'second'),
  )
    ? 'fraction'
    : 'second';
}

export function needsEntryLabel(item: InboxItem, items: InboxItem[]): boolean {
  return (
    item.kind === 'result' &&
    items.some(
      (other) =>
        other.kind === 'result' &&
        other.id !== item.id &&
        other.origin.conversationId === item.origin.conversationId &&
        other.preview === item.preview &&
        other.subject === item.subject &&
        other.source === item.source &&
        other.state === item.state &&
        inboxTime(other.time) === inboxTime(item.time),
    )
  );
}
