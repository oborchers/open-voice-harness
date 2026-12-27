import { ChevronRight } from 'lucide-react';
import { useId } from 'react';
import { InboxItemDetail } from './inbox-item-detail';
import { TextReadToggle } from './inbox-read-preference';
import { sideOf } from './inbox-queries';
import { inboxTime, type OriginPrecision } from './inbox-time';
import { InboxOriginLabel } from './inbox-origin';
import { MarkdownPreview } from './markdown';
import { Topic } from './topic';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxReadFilter } from '@ovh/core/contracts';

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
  if (item.kind === 'artifact') return 'Text';
  if (item.kind === 'notice') return validityLabel[item.validity];
  if (item.kind === 'question') return 'Open question';
  return resultLabel[item.state];
}

function DeliverySummary({ item }: { item: InboxItem }) {
  if (item.kind === 'result' || item.kind === 'artifact') return null;
  if (item.delivery === 'accepted') return <span> · Model accepted it</span>;
  return null;
}

interface RowProps {
  item: InboxItem;
  precision: OriginPrecision;
  view: InboxReadFilter;
  showEntry: boolean;
  access: InboxAccess;
  expanded: boolean;
  inCall: boolean;
  toggle: (from: HTMLElement) => void;
  hidden: (from: HTMLElement) => void;
  openOrigin: (item: InboxItem) => void;
  marked: (item: InboxItem) => void;
}

export function InboxRow({
  item,
  expanded,
  inCall,
  toggle,
  precision,
  view,
  showEntry,
  ...detail
}: RowProps) {
  const id = useId();
  // A text has no detail here: a tap goes to its conversation and opens it.
  const text = item.kind === 'artifact';
  return (
    <li className="border-b border-line">
      <button
        type="button"
        {...(!text && { 'aria-expanded': expanded, 'aria-controls': id })}
        onClick={(event) => (text ? detail.openOrigin(item) : toggle(event.currentTarget))}
        className="group relative block w-full min-w-0 cursor-pointer rounded-lg py-3 pr-6 text-left hover:bg-soft focus-visible:bg-soft"
      >
        <ReadStatus item={item} view={view} />
        <RowTopic item={item} />
        <span className="block text-sm font-medium wrap-anywhere">
          {item.kind === 'artifact' ? (
            item.subject
          ) : item.preview ? (
            <MarkdownPreview text={item.preview} />
          ) : item.kind === 'result' ? (
            item.subject
          ) : (
            itemState(item)
          )}
        </span>
        <span className="mt-1 block text-xs wrap-anywhere text-muted">
          <span className="font-semibold text-ink">{itemState(item)}</span>
          <DeliverySummary item={item} />
          {showEntry && item.origin.sequence !== undefined && ` · Entry ${item.origin.sequence}`}
          {item.kind === 'notice' && item.sharedTopic && ` · ${item.sharedTopic}`}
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
      {text && <TextReadToggle item={item} access={detail.access} />}
      <div id={id} hidden={!expanded}>
        {expanded && <InboxItemDetail item={item} {...detail} />}
      </div>
    </li>
  );
}

function RowTopic({ item }: { item: InboxItem }) {
  return 'topic' in item && item.topic ? <Topic topic={item.topic} /> : null;
}

/** The tab already says New or Read. Only a moved entry and an earlier one need a word. */
function ReadStatus({ item, view }: { item: InboxItem; view: InboxReadFilter }) {
  const side = sideOf(item);
  const text =
    side !== view
      ? side === 'read'
        ? 'Moved to Read'
        : 'Moved to New'
      : item.readState === 'unknown'
        ? 'Earlier item'
        : undefined;
  return text && <span className="mb-1 block text-xs font-semibold text-muted">{text}</span>;
}
