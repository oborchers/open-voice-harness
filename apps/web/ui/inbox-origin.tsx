import { inboxStartTime, type OriginPrecision } from './inbox-time';
import type { InboxOrigin } from '@ovh/core/contracts';

export function InboxOriginLabel({
  origin,
  precision,
}: {
  origin: InboxOrigin;
  precision?: OriginPrecision;
}) {
  return (
    <>
      <span className="block font-medium">
        Conversation: {origin.untitled ? 'Untitled conversation' : origin.title}
      </span>
      <span className="block">
        Started{' '}
        <time dateTime={origin.createdAt}>{inboxStartTime(origin.createdAt, precision)}</time>
      </span>
    </>
  );
}
