import { useMutation } from '@tanstack/react-query';
import { Attachments } from './attachments';
import { Button } from './button';
import { useInboxDetail } from './inbox-queries';
import { InboxReadPreference } from './inbox-read-preference';
import { inboxTime } from './inbox-time';
import { isPlainText, Markdown } from './markdown';
import { MessageContext } from './session-message';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxDetail, InboxItem } from '@ovh/core/contracts';

const deliveryLabel = {
  queued: 'No delivery recorded',
  handed_off: 'Sent to the model',
  accepted: 'Accepted by the model',
};

function DetailMeta({ item }: Pick<InboxDetail, 'item'>) {
  const message = item.kind === 'notice' || item.kind === 'question' ? item : undefined;
  return (
    <dl className="space-y-1 text-xs wrap-anywhere text-muted">
      <div>
        <dt className="inline font-medium">Conversation reference </dt>
        <dd className="inline">{item.origin.conversationId}</dd>
      </div>
      {item.kind === 'result' && (
        <div>
          <dt className="inline font-medium">Result reference </dt>
          <dd className="inline">{item.id}</dd>
        </div>
      )}
      {message && (
        <div>
          <dt className="inline font-medium">Delivery </dt>
          <dd className="inline">{deliveryLabel[message.delivery]}</dd>
        </div>
      )}
      {message?.sourceRef && (
        <div>
          <dt className="inline font-medium">Source reference </dt>
          <dd className="inline">{message.sourceRef}</dd>
        </div>
      )}
      {message?.expiresAt && (
        <div>
          <dt className="inline font-medium">Expires </dt>
          <dd className="inline">
            <time dateTime={message.expiresAt}>{inboxTime(message.expiresAt)}</time>
          </dd>
        </div>
      )}
      {message?.taskId && (
        <div>
          <dt className="inline font-medium">Related task </dt>
          <dd className="inline">
            {message.taskTitle && `${message.taskTitle} · `}
            {message.taskId}
          </dd>
        </div>
      )}
    </dl>
  );
}

interface DetailProps {
  item: InboxItem;
  access: InboxAccess;
  hidden: (from: HTMLElement) => void;
  openOrigin: (item: InboxItem) => void;
  marked: (item: InboxItem) => void;
}

export function InboxItemDetail({ item, access, hidden, openOrigin, marked }: DetailProps) {
  const { query, detail, changed } = useInboxDetail(access, item.id);
  const loading = query.isFetching;
  const failed = !loading && query.isError;
  const stale = changed || Boolean(detail && detail.item.readRevision !== item.readRevision);
  const load = () => {
    if (loading) return;
    void (query.hasNextPage ? query.fetchNextPage() : query.refetch());
  };
  return (
    <div className="space-y-2 pb-3">
      <DetailStatus {...{ loading, failed, changed, gone: detail === null }} />
      {detail && <DetailBody detail={detail} item={item} />}
      {detail && (
        <InboxReadPreference
          displayed={detail.item}
          current={item}
          access={access}
          marked={marked}
        />
      )}
      <div className="flex flex-wrap items-center gap-1">
        {!stale && (query.hasNextPage || query.isError) && (
          <Button aria-disabled={loading} onClick={load}>
            {failed ? 'Try again' : 'Read more'}
          </Button>
        )}
        {detail && (
          <Button variant="ghost" onClick={() => openOrigin(item)}>
            {item.kind === 'result' ? 'View result in conversation' : 'View conversation'}
          </Button>
        )}
        {detail && item.kind === 'notice' && item.validity !== 'current' && (
          <HideNotice itemId={item.id} access={access} hidden={hidden} />
        )}
      </div>
    </div>
  );
}

function DetailStatus({
  loading,
  failed,
  changed,
  gone,
}: Record<'loading' | 'failed' | 'changed' | 'gone', boolean>) {
  const note = (text: string) => (
    <p role="status" className="text-sm text-muted">
      {text}
    </p>
  );
  return (
    <>
      {loading && note('Loading details…')}
      {failed && (
        <p role="alert" className="text-sm text-bad">
          Could not load details.
        </p>
      )}
      {changed &&
        note('The result changed while loading. Close and reopen it to read the current result.')}
      {gone && note('The original item is no longer available.')}
    </>
  );
}

function DetailBody({ detail, item }: { detail: InboxDetail; item: InboxItem }) {
  const { text, optionLabels: labels, files } = detail;
  const context = 'context' in detail.item ? detail.item.context : undefined;
  return (
    <>
      {context && <MessageContext context={context} />}
      {/* After the sentence, the message follows in full, also when its row already shows it. */}
      {(context || text !== item.preview || !isPlainText(text)) && (
        <Markdown text={text} className="text-sm wrap-anywhere" />
      )}
      {files && (
        <Attachments items={files} conversation={item.origin.conversationId} side="start" />
      )}
      {labels && (
        <ul
          aria-label="Answer options"
          className="list-disc space-y-0.5 pl-5 text-sm wrap-anywhere"
        >
          {labels.map((label, index) => (
            <li key={index}>{label}</li>
          ))}
        </ul>
      )}
      <DetailMeta item={item} />
    </>
  );
}

function HideNotice({
  itemId,
  access,
  hidden,
}: Pick<DetailProps, 'access' | 'hidden'> & { itemId: string }) {
  const hide = useMutation({
    mutationFn: async (button: HTMLElement) => {
      await access.hide(itemId);
      hidden(button);
    },
  });
  return (
    <div className="space-y-1">
      <Button
        aria-disabled={hide.isPending}
        onClick={(event) => {
          if (!hide.isPending) hide.mutate(event.currentTarget);
        }}
      >
        {hide.isPending ? 'Removing…' : 'Remove from inbox'}
      </Button>
      <p className="text-xs text-muted">The original notice stays in its conversation.</p>
      {hide.isError && (
        <p role="alert" className="text-sm text-bad">
          Could not remove the notice. Try again.
        </p>
      )}
    </div>
  );
}
