import type { Conversation, ConversationView, TranscriptEntry } from '@ovh/core/contracts';

/** Which part of a conversation's transcript to read. */
export type HistoryRead =
  { latest: true } | { before: number } | { around: number } | { after: number };

/** Messages a window holds. A spoken message is many entries. */
const windowSize = 20;
/** Entries of a page read forward. */
const pageSize = 100;

function historyPath(
  base: string,
  id: string,
  read: HistoryRead,
  { limit = 'after' in read ? pageSize : windowSize, attachmentStatus = true } = {},
): string {
  let position: string;
  if ('latest' in read) position = 'latest=true';
  else if ('before' in read) position = `before=${read.before}`;
  else if ('around' in read) position = `around=${read.around}`;
  else position = `cursor=${read.after}`;
  return `${base}/${id}?limit=${limit}&${position}${attachmentStatus ? '&includeAttachmentStatus=true' : ''}`;
}

/** Every page of a conversation, oldest first. Export and downloads read it this way. */
async function readWhole(
  page: (cursor: number) => Promise<ConversationView>,
): Promise<{ conversation: Conversation; entries: TranscriptEntry[] }> {
  const entries: TranscriptEntry[] = [];
  let cursor = 0;
  for (;;) {
    const next = await page(cursor);
    entries.push(...next.entries);
    if (next.nextCursor === undefined) return { conversation: next.conversation, entries };
    cursor = next.nextCursor;
  }
}

type Read = <T>(path: string) => Promise<T>;

/** Reads of one conversation's transcript: the whole of it, and one bounded window. */
export function historyApi(
  base: string,
  json: Read,
  fetch: typeof globalThis.fetch,
  parse: (response: Response) => Promise<ConversationView>,
) {
  return {
    view: (id: string, options?: { includeAttachmentStatus: boolean }) =>
      readWhole((after) =>
        json<ConversationView>(
          historyPath(
            base,
            id,
            { after },
            { attachmentStatus: options?.includeAttachmentStatus === true },
          ),
        ),
      ),
    window: (id: string, read: HistoryRead, signal?: AbortSignal) =>
      fetch(historyPath(base, id, read), {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(parse),
  };
}
