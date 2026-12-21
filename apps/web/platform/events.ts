import type { Event, Snapshot } from '@ovh/core/contracts';

export interface EventConsumer {
  /** `recovered` is true when the previous event position expired and this snapshot replaces it. */
  snapshot(value: Snapshot, recovered?: boolean): void;
  event(value: Event): void;
  reload(): void;
  signIn?(): void;
  reconnected?(): void;
}

/** Events that concern every conversation of the working folder. */
const folderWide = new Set([
  'conversation.selected',
  'conversation.title',
  'conversations.changed',
  'config.changed',
  'inbox.changed',
]);

/** An independent status connection. It never feeds historical events into audio control. */
export function connectEvents(
  consumer: EventConsumer,
  environment = {
    // Browsers reject fetch when it is called as a method of another object.
    fetch: globalThis.fetch.bind(globalThis),
    after: (milliseconds: number, work: () => void) => {
      const timer = setTimeout(work, milliseconds);
      return () => clearTimeout(timer);
    },
  },
): () => void {
  const abort = new AbortController();
  let retryMs = 1000;
  let connected = false;
  let expired = false;
  let cursor: number | undefined;
  let session: string | undefined;
  let cancelRetry: (() => void) | undefined;
  const request = (path: string, headers?: Record<string, string>) =>
    environment.fetch(path, {
      credentials: 'same-origin',
      signal: abort.signal,
      ...(headers ? { headers } : {}),
    });
  async function connect() {
    const fresh = cursor === undefined;
    try {
      if (fresh) {
        const response = await request('/v1/session');
        if (terminal(response)) return;
        if (!response.ok) throw new Error('Snapshot unavailable');
        const snapshot = (await response.json()) as Snapshot;
        if (abort.signal.aborted) return;
        consumer.snapshot(snapshot, expired);
        expired = false;
        cursor = snapshot.watermark;
        session = snapshot.session.id;
      }
      const response = await request('/v1/events', { 'Last-Event-ID': String(cursor) });
      if (abort.signal.aborted) return;
      if (response.status === 410) {
        // The position expired. Take a new snapshot; the backoff below stops a tight loop.
        cursor = undefined;
        expired = true;
        throw new Error('Event position expired');
      }
      if (terminal(response)) return;
      if (!response.ok || !response.body) throw new Error('Events unavailable');
      // A fresh snapshot already decided what to read again; only a kept cursor may have gaps.
      if (connected && !fresh) consumer.reconnected?.();
      connected = true;
      await consume(response.body, abort.signal, (event) => {
        if (!Number.isSafeInteger(event.seq) || event.seq <= cursor!) return;
        // A selection made elsewhere is announced under the newly selected session.
        const elsewhere = event.sessionId !== session;
        if (elsewhere && !folderWide.has(event.type)) return;
        consumer.event(event);
        cursor = event.seq;
        retryMs = 1000;
      });
    } catch {
      // A broken connection preserves the last applied cursor for the next attempt.
    }
    if (!abort.signal.aborted) {
      cancelRetry = environment.after(retryMs, () => void connect());
      retryMs = Math.min(retryMs * 2, 30000);
    }
  }
  function terminal(response: Response): boolean {
    if (![400, 401, 403, 410].includes(response.status)) return false;
    if (response.status === 401 || response.status === 403) consumer.signIn?.();
    else consumer.reload();
    abort.abort();
    return true;
  }
  void connect();
  return () => {
    abort.abort();
    cancelRetry?.();
  };
}

async function consume(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  apply: (event: Event) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return;
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame.split('\n').find((line) => line.startsWith('data: '));
        if (!data) continue;
        apply(JSON.parse(data.slice(6)) as Event);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
