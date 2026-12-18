import { useCallback, useEffect, useState } from 'react';
import type { InboxStatus } from '@ovh/core/contracts';
import type { Ports } from './hooks';

/** Refresh on actual changes and recovery, never on a timer or transcript activity. */
export function useInboxStatus(ports: Ports, remoteRevision: number, enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [count, setCount] = useState<number>();
  const [counts, setCounts] = useState<InboxStatus['counts']>();
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(
    () =>
      ports.env.watchPage(() => {
        if (ports.env.pageVisible()) refresh();
      }),
    [ports, refresh],
  );
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void ports.api.inbox.status(controller.signal).then(
      (status) => {
        if (controller.signal.aborted) return;
        setCount(status.unreadCount);
        setCounts(status.counts);
        setFailed(false);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [ports, remoteRevision, revision, enabled]);
  return { count, counts, failed, refresh, revision: `${remoteRevision}:${revision}` };
}
