import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem } from '@ovh/core/contracts';

/** Mounted only after deliberate expansion and successful detail rendering. */
export function InboxReadPreference({
  displayed,
  current,
  access,
  changed,
  confirmed,
}: {
  displayed: InboxItem;
  current: InboxItem;
  access: InboxAccess;
  changed: () => void;
  confirmed: (item: InboxItem) => void;
}) {
  const attempted = useRef(false);
  const [state, setState] = useState<'saving' | 'failed'>();
  const save = async (readState: 'read' | 'unread') => {
    setState('saving');
    try {
      const saved = await access.setRead(displayed, readState);
      setState(undefined);
      confirmed(saved);
      changed();
    } catch {
      setState('failed');
    }
  };
  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;
    if (displayed.readState !== 'read' && displayed.readRevision !== undefined) void save('read');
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
          aria-disabled={state === 'saving'}
          onClick={() => {
            if (state !== 'saving') void save(current.readState === 'read' ? 'unread' : 'read');
          }}
        >
          {state === 'saving'
            ? 'Saving read status…'
            : current.readState === 'read'
              ? 'Mark as unread'
              : 'Mark as read'}
        </Button>
      )}
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          Could not save read status. Try again.
        </p>
      )}
    </div>
  );
}
