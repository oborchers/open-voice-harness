import { inboxStartTime } from './inbox-time';
import type { InboxOrigin } from '@ovh/core/contracts';

export function InboxOriginLabel({ origin }: { origin: InboxOrigin }) {
  return (
    <>
      <span className="block font-medium">
        Conversation: {origin.untitled ? 'Untitled conversation' : origin.title}
      </span>
      <span className="block">
        Started <time dateTime={origin.createdAt}>{inboxStartTime(origin.createdAt)}</time>
      </span>
    </>
  );
}
