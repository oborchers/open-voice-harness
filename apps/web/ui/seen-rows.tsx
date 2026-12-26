import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import type { InboxVersion } from '@ovh/core/contracts';
import { inViewWatcher } from '../platform/in-view';
import type { InboxAccess } from '../platform/inbox-api';
import { useReportSeen } from './inbox-queries';

type Watch = (element: Element, version: InboxVersion) => () => void;
const SeenContext = createContext<Watch | undefined>(undefined);

/** Reports the inbox entries whose rows the user had on the screen in this conversation. */
export function SeenRows({ access, children }: { access: InboxAccess; children: ReactNode }) {
  const report = useReportSeen(access);
  const [rows] = useState(inViewWatcher);
  const watch = useCallback<Watch>(
    (element, version) => rows.watch(element, () => report(version)),
    [rows, report],
  );
  return <SeenContext.Provider value={watch}>{children}</SeenContext.Provider>;
}

/** The ref of the part of a row that has to be on the screen for its entry to count as seen. */
export function useSeenRow(version: InboxVersion | undefined) {
  const watch = useContext(SeenContext);
  const id = version?.id;
  const readRevision = version?.readRevision;
  return useCallback(
    (element: Element | null) => {
      if (!element || !watch || !id || readRevision === undefined) return;
      return watch(element, { id, readRevision });
    },
    [watch, id, readRevision],
  );
}
