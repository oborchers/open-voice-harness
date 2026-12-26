import type { QueryClient } from '@tanstack/react-query';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxSeenReport } from '@ovh/core/contracts';

export type SeenVersion = InboxSeenReport['items'][number];
type Seen = { version: SeenVersion; saved?: ((item: InboxItem) => void) | undefined };
/** Puts the server's answer into what the browser shows. */
type Show = (items: InboxItem[], saved: (item: InboxItem) => void) => Promise<void>;

/**
 * What the user saw and the server has not taken yet. A report stays until it succeeds, so a lost
 * connection or a restarted server does not lose it.
 */
class SeenReports {
  private readonly waiting = new Map<string, Seen>();
  private readonly done = new Set<string>();
  private busy = false;
  constructor(
    private readonly inbox: InboxAccess,
    private readonly show: Show,
  ) {}

  report({ id, readRevision }: SeenVersion, saved?: Seen['saved']): void {
    const key = `${id}@${readRevision}`;
    if (this.done.has(key)) return;
    this.waiting.set(key, { version: { id, readRevision }, saved });
    // Rows that come into view together go in one request.
    queueMicrotask(() => void this.send());
  }

  async send(): Promise<void> {
    const batch = [...this.waiting].slice(0, 50);
    const [first, ...rest] = batch.map(([, { version }]) => version);
    if (this.busy || !first) return;
    this.busy = true;
    try {
      const { items } = await this.inbox.seen({ items: [first, ...rest] });
      for (const [key] of batch) {
        this.waiting.delete(key);
        this.done.add(key);
      }
      await this.show(items, (item) =>
        batch.find(([key]) => key === `${item.id}@${item.readRevision}`)?.[1].saved?.(item),
      );
    } catch {
      // Sent again at the next page return or reconnect.
      this.busy = false;
      return;
    }
    this.busy = false;
    await this.send();
  }
}

const reports = new WeakMap<QueryClient, SeenReports>();

/** Tell the server that the user has this version on a visible page. */
export function reportSeen(
  { client, inbox, show }: { client: QueryClient; inbox: InboxAccess; show: Show },
  version: SeenVersion,
  saved?: Seen['saved'],
): void {
  const known = reports.get(client) ?? new SeenReports(inbox, show);
  reports.set(client, known);
  known.report(version, saved);
}

/** Send what is still waiting. Called whenever the browser reads the server's state again. */
export function sendSeen(client: QueryClient): void {
  void reports.get(client)?.send();
}
