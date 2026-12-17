import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { InboxReadPreference } from './inbox-read-preference';
import { inboxTime, type OriginPrecision } from './inbox-time';
import { InboxOriginLabel } from './inbox-origin';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxDetail, InboxItem } from '@ovh/core/contracts';

function useDetail(access: InboxAccess, item: InboxItem, observed: (item: InboxItem) => void) {
  const controller = useRef<AbortController>(undefined);
  const observer = useRef(observed);
  observer.current = observed;
  const current = useRef(item);
  current.current = item;
  const latest = useRef<InboxDetail | null>(undefined);
  const [detail, setDetail] = useState<InboxDetail | null>();
  const [state, setState] = useState<'loading' | 'ready' | 'failed' | 'changed'>('loading');
  const id = item.id;
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    void read(access, id, request.signal);
    return () => request.abort();
  }, [access, id]);

  async function read(source: InboxAccess, itemId: string, signal: AbortSignal, offset = 0) {
    setState('loading');
    const observe = observer.current;
    const prior = latest.current;
    try {
      const next = await source.detail(itemId, offset, signal);
      if (signal.aborted) return;
      if (
        offset &&
        prior &&
        (!next ||
          next.item.readRevision !== prior.item.readRevision ||
          current.current.readRevision !== prior.item.readRevision)
      ) {
        setState('changed');
        return;
      }
      if (next) observe(next.item);
      const value = next && offset && prior ? { ...next, text: prior.text + next.text } : next;
      latest.current = value;
      setDetail(value);
      setState('ready');
    } catch {
      if (!signal.aborted) setState('failed');
    }
  }
  const stale =
    state === 'changed' || Boolean(detail && detail.item.readRevision !== item.readRevision);
  return {
    detail,
    state,
    stale,
    load: () => {
      const signal = controller.current?.signal;
      if (signal && state !== 'loading' && !stale)
        void read(access, id, signal, detail?.nextOffset);
    },
  };
}

const deliveryLabel = {
  queued: 'No delivery recorded',
  handed_off: 'Sent to the model',
  context_accepted: 'Accepted by the model',
  heard: 'Playback confirmed',
  uncertain: 'Delivery uncertain',
};

function DetailMeta({
  item,
  precision,
}: Pick<InboxDetail, 'item'> & { precision: OriginPrecision }) {
  return (
    <dl className="space-y-1 text-xs wrap-anywhere text-muted">
      <div>
        <dt className="inline font-medium">Origin </dt>
        <dd className="inline">
          <InboxOriginLabel origin={item.origin} precision={precision} />
        </dd>
      </div>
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
      {item.kind !== 'result' && (
        <div>
          <dt className="inline font-medium">Delivery </dt>
          <dd className="inline">
            {item.delivery === 'handed_off' && item.modelHandoff === 'accepted'
              ? 'Accepted by the model'
              : deliveryLabel[item.delivery]}
            {item.delivery === 'uncertain' &&
              item.modelHandoff &&
              (item.modelHandoff === 'accepted'
                ? ' · Accepted by the model'
                : ' · Sent to the model')}
          </dd>
        </div>
      )}
      {item.kind !== 'result' && item.sourceRef && (
        <div>
          <dt className="inline font-medium">Source reference </dt>
          <dd className="inline">{item.sourceRef}</dd>
        </div>
      )}
      {item.kind !== 'result' && item.expiresAt && (
        <div>
          <dt className="inline font-medium">Expires </dt>
          <dd className="inline">
            <time dateTime={item.expiresAt}>{inboxTime(item.expiresAt)}</time>
          </dd>
        </div>
      )}
      {item.kind !== 'result' && item.taskId && (
        <div>
          <dt className="inline font-medium">Related task </dt>
          <dd className="inline">
            {item.taskTitle && `${item.taskTitle} · `}
            {item.taskId}
          </dd>
        </div>
      )}
    </dl>
  );
}

interface DetailProps {
  precision: OriginPrecision;
  item: InboxItem;
  observed: (item: InboxItem) => void;
  access: InboxAccess;
  hidden: (from: HTMLElement) => void;
  openOrigin: (item: InboxItem) => void;
  changed: () => void;
  confirmed: (item: InboxItem) => void;
}

export function InboxItemDetail({
  item,
  access,
  observed,
  hidden,
  openOrigin,
  changed,
  confirmed,
  precision,
}: DetailProps) {
  const itemId = item.id;
  const { detail, state, stale, load } = useDetail(access, item, observed);
  return (
    <div className="space-y-2 pb-3">
      {state === 'loading' && (
        <p role="status" className="text-sm text-muted">
          Loading details…
        </p>
      )}
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          Could not load details.
        </p>
      )}
      {state === 'changed' && (
        <p role="status" className="text-sm text-muted">
          The result changed while loading. Close and reopen it to read the current result.
        </p>
      )}
      {detail === null && (
        <p role="status" className="text-sm text-muted">
          The original item is no longer available.
        </p>
      )}
      {detail && <DetailBody precision={precision} detail={detail} preview={item.preview} />}
      {detail && (
        <InboxReadPreference
          displayed={detail.item}
          current={item}
          access={access}
          changed={changed}
          confirmed={confirmed}
        />
      )}
      <DetailActions {...{ detail, state, stale, load, itemId, access, hidden, openOrigin }} />
    </div>
  );
}

function DetailActions({
  detail,
  state,
  stale,
  load,
  itemId,
  access,
  hidden,
  openOrigin,
}: {
  detail: InboxDetail | null | undefined;
  state: string;
  stale: boolean;
  load: () => void;
  itemId: string;
  access: InboxAccess;
  hidden: DetailProps['hidden'];
  openOrigin: DetailProps['openOrigin'];
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {!stale && (detail?.nextOffset !== undefined || state === 'failed') && (
        <Button aria-disabled={state === 'loading'} onClick={load}>
          {state === 'failed' ? 'Try again' : 'Read more'}
        </Button>
      )}
      {detail && (
        <Button variant="ghost" onClick={() => openOrigin(detail.item)}>
          {detail.item.kind === 'result' ? 'View result in conversation' : 'View conversation'}
        </Button>
      )}
      {detail?.item.kind === 'notice' && detail.item.validity !== 'current' && (
        <HideNotice itemId={itemId} access={access} hidden={hidden} />
      )}
    </div>
  );
}

function DetailBody({
  detail,
  preview,
  precision,
}: {
  detail: InboxDetail;
  preview: string;
  precision: OriginPrecision;
}) {
  return (
    <>
      {detail.text !== preview && (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap">{detail.text}</p>
      )}
      {detail.optionLabels && (
        <ul
          aria-label="Answer options"
          className="list-disc space-y-0.5 pl-5 text-sm wrap-anywhere"
        >
          {detail.optionLabels.map((label, index) => (
            <li key={index}>{label}</li>
          ))}
        </ul>
      )}
      <DetailMeta item={detail.item} precision={precision} />
    </>
  );
}

function HideNotice({
  itemId,
  access,
  hidden,
}: Pick<DetailProps, 'access' | 'hidden'> & { itemId: string }) {
  const [tidy, setTidy] = useState<'saving' | 'failed'>();
  const remove = async (button: HTMLElement) => {
    setTidy('saving');
    try {
      await access.hide(itemId);
      hidden(button);
    } catch {
      setTidy('failed');
    }
  };
  return (
    <div className="space-y-1">
      <Button
        aria-disabled={tidy === 'saving'}
        onClick={(event) => {
          if (tidy !== 'saving') void remove(event.currentTarget);
        }}
      >
        {tidy === 'saving' ? 'Removing…' : 'Remove from inbox'}
      </Button>
      <p className="text-xs text-muted">The original notice stays in its conversation.</p>
      {tidy === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          Could not remove the notice. Try again.
        </p>
      )}
    </div>
  );
}
