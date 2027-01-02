import type { Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Scheduler } from '@ovh/core/contracts';
import type { BasisFiles } from '../platform/basis-files';

const hour = 60 * 60 * 1000;
/** As long as the event log keeps what happened. */
const kept = 30 * 24 * hour;

interface Retention {
  store: Pick<Store, 'workspace'>;
  folder: string;
  files: BasisFiles;
  now: () => number;
}

/**
 * Finishes the sheets that are only a basis and removes the files that no waiting decision and no
 * current sheet names, once either was so for 30 days.
 */
export function sweepBasis({ store, folder, files, now }: Retention): void {
  const use = store.workspace.basisUse(folder);
  const before = files.unused();
  const unused: Record<string, string> = {};
  const expired = (id: string) => {
    const since = before[id] ?? new Date(now()).toISOString();
    if (now() - Date.parse(since) >= kept) return true;
    unused[id] = since;
    return false;
  };
  for (const id of use.idleSheets())
    if (expired(id)) store.workspace.documents.finish(folder, { id: parseId('doc', id) });
  for (const id of files.ids()) if (!use.mentioned(id) && expired(id)) files.remove(id);
  if (JSON.stringify(unused) !== JSON.stringify(before)) files.saveUnused(unused);
}

/** Sweeps at the start and then every hour. */
export function basisRetention(retention: Retention, scheduler: Scheduler) {
  let cancel: (() => void) | undefined;
  function sweep() {
    try {
      sweepBasis(retention);
    } catch (error) {
      console.warn('Basis retention failed', error);
    }
    cancel = scheduler.after(hour, sweep);
  }
  cancel = scheduler.after(0, sweep);
  return () => cancel?.();
}
