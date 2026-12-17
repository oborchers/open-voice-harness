import { ChevronRight } from 'lucide-react';
import { useId, useState, useMemo } from 'react';
import { InboxItemDetail } from './inbox-item-detail';
import { inboxTime, type OriginPrecision } from './inbox-time';
import { InboxOriginLabel } from './inbox-origin';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem } from '@ovh/core/contracts';

const validityLabel = {
  current: 'Current notice',
  expired: 'Expired notice',
  withdrawn: 'Withdrawn notice',
  superseded: 'Replaced notice',
};
const resultLabel = {
  completed: 'Completed result',
  failed: 'Failed result',
  cancelled: 'Cancelled result',
  unknown: 'Outcome unconfirmed',
};

function itemState(item: InboxItem) {
  if (item.kind === 'notice') return validityLabel[item.validity];
  if (item.kind === 'question') return 'Open question';
  return resultLabel[item.state];
}

function DeliverySummary({ item }: { item: InboxItem }) {
  if (item.kind === 'result') return null;
  if (item.delivery === 'uncertain')
    return <span className="text-warn"> · Delivery uncertain</span>;
  if (item.delivery === 'context_accepted') return <span> · Model accepted it</span>;
  return null;
}

interface RowProps {
  item: InboxItem;
  precision: OriginPrecision;
  showEntry: boolean;
  access: InboxAccess;
  expanded: boolean;
  inCall: boolean;
  toggle: () => void;
  hidden: (from: HTMLElement) => void;
  openOrigin: (item: InboxItem) => void;
  changed: () => void;
  confirmed: (item: InboxItem) => void;
  confirmedRead: InboxItem['readState'];
}

/** A confirmed read state outranks the list's until the next refresh reconciles them. */
function displayed(
  summary: InboxItem,
  observed: { item: InboxItem; base: InboxItem } | undefined,
  confirmedRead: InboxItem['readState'],
): InboxItem {
  const readState = confirmedRead ?? summary.readState;
  if (observed && observed.base === summary)
    return { ...observed.item, readState: readState ?? 'unknown' };
  return confirmedRead ? { ...summary, readState: confirmedRead } : summary;
}

export function InboxRow({
  item: summary,
  expanded,
  inCall,
  toggle,
  precision,
  showEntry,
  confirmedRead,
  ...detail
}: RowProps) {
  const id = useId();
  const [observed, setObserved] = useState<{ item: InboxItem; base: InboxItem }>();
  const observe = useMemo(
    () => (item: InboxItem) => setObserved({ item, base: summary }),
    [summary],
  );
  // Detail metadata can outlive a fold. The server summary owns the personal preference.
  const item = displayed(summary, observed, confirmedRead);
  return (
    <li className="border-b border-line">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={toggle}
        className="group relative block w-full min-w-0 cursor-pointer rounded-lg py-3 pr-6 text-left hover:bg-soft focus-visible:bg-soft"
      >
        <ReadStatus item={item} />
        <span className="block text-sm font-medium wrap-anywhere">
          {item.preview || (item.kind === 'result' ? item.subject : itemState(item))}
        </span>
        <span className="mt-1 block text-xs text-muted">
          <span className="font-semibold text-ink">{itemState(item)}</span>
          <DeliverySummary item={item} />
          {showEntry && item.origin.sequence !== undefined && ` · Entry ${item.origin.sequence}`}
          {item.kind === 'notice' && item.topic && ` · ${item.topic}`}
        </span>
        <span className="mt-1.5 block text-xs wrap-anywhere text-muted">
          From {item.source}
          {' · '}
          {item.kind === 'result' ? 'Outcome recorded' : 'Received'}{' '}
          <time dateTime={item.time}>{inboxTime(item.time)}</time>
          {item.kind === 'result' && item.preview && <span className="block">{item.subject}</span>}
        </span>
        <span className="mt-0.5 block text-xs wrap-anywhere text-muted">
          <InboxOriginLabel origin={item.origin} precision={precision} />
          {inCall && <span className="block font-medium">Current call</span>}
        </span>
        <ChevronRight
          className="absolute top-3 right-0 size-4 text-muted group-aria-expanded:rotate-90"
          aria-hidden="true"
        />
      </button>
      <div id={id} hidden={!expanded}>
        {expanded && (
          <InboxItemDetail precision={precision} item={item} observed={observe} {...detail} />
        )}
      </div>
    </li>
  );
}

function ReadStatus({ item }: { item: InboxItem }) {
  return (
    <span className="mb-1 block text-xs font-semibold text-muted">
      {item.readState === 'unread' ? (
        <span className="text-accent">Unread</span>
      ) : item.readState === 'read' ? (
        'Read'
      ) : (
        'Earlier item · Read status unknown'
      )}
    </span>
  );
}
