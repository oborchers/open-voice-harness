import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from './button';
import { useSetRead } from './inbox-queries';
import { reportSeen } from './seen-reports';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem } from '@ovh/core/contracts';

/** Mounted only after deliberate expansion and successful detail rendering. */
export function InboxReadPreference({
  displayed,
  current,
  access,
  marked,
}: {
  displayed: InboxItem;
  current: InboxItem;
  access: InboxAccess;
  marked: (item: InboxItem) => void;
}) {
  const attempted = useRef(false);
  const client = useQueryClient();
  const write = useSetRead(access);
  const save = (readState: 'read' | 'unread') =>
    write.mutate({ item: displayed, readState, saved: marked });
  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;
    const { id, readState, readRevision } = displayed;
    if (readState !== 'read' && readRevision !== undefined)
      reportSeen(client, access, { id, readRevision }, marked);
  });
  const stale = current.readRevision !== displayed.readRevision;
  return (
    <div className="space-y-1">
      {stale ? (
        <p role="status" className="text-xs text-muted">
          This result changed. Close and reopen it to read the current result.
        </p>
      ) : (
        <Button
          variant="ghost"
          aria-disabled={write.isPending}
          onClick={() => {
            if (!write.isPending) save(current.readState === 'read' ? 'unread' : 'read');
          }}
        >
          {write.isPending
            ? 'Saving read status…'
            : current.readState === 'read'
              ? 'Mark as unread'
              : 'Mark as read'}
        </Button>
      )}
      {write.isError && (
        <p role="alert" className="text-sm text-bad">
          Could not save read status. Try again.
        </p>
      )}
    </div>
  );
}

/** An entry that opens no detail carries its read control in the list. */
export function TextReadToggle({ item, access }: { item: InboxItem; access: InboxAccess }) {
  const write = useSetRead(access);
  return (
    <div className="pb-2">
      <Button
        variant="ghost"
        aria-disabled={write.isPending}
        onClick={(event) => {
          if (write.isPending) return;
          const list = event.currentTarget.closest('ul');
          write.mutate({
            item,
            readState: item.readState === 'read' ? 'unread' : 'read',
            // The entry leaves this view, so the focus stays with the list.
            saved: () => list?.focus(),
          });
        }}
      >
        {write.isPending
          ? 'Saving read status…'
          : item.readState === 'read'
            ? 'Mark as unread'
            : 'Mark as read'}
      </Button>
      {write.isError && (
        <p role="alert" className="text-sm text-bad">
          Could not save read status. Try again.
        </p>
      )}
    </div>
  );
}
