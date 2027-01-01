import type { Event, FolderEvent, Snapshot } from '@ovh/core/contracts';

export interface EventConsumer {
  /** `recovered` is true when the previous event position expired and this snapshot replaces it. */
  snapshot(value: Snapshot, recovered?: boolean): void;
  event(value: Event | FolderEvent): void;
  reload(): void;
  signIn?(): void;
  reconnected?(): void;
  /** Reports each change between an open event stream and none. */
  connection?(live: boolean): void;
}

/** Events that concern every conversation of the working folder. */
const folderWide = new Set([
  'conversation.selected',
  'conversation.title',
  'conversations.changed',
  'config.changed',
  'inbox.changed',
  'artifact.deleted',
  'decision.changed',
  'document.changed',
  'canvas.changed',
  'canvas.present',
  'senders.changed',
]);

/** Stops the connection. `retry` opens it again at once instead of waiting for the next attempt. */
export type EventChannel = (() => void) & { retry?(): void };

/** The server pings an idle stream every 15 s. Two missed pings mean the connection is gone. */
const quietMs = 35_000;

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
): EventChannel {
  const channel = new Channel(consumer, environment);
  channel.open();
  return Object.assign(() => channel.close(), { retry: () => channel.retry() });
}

interface Environment {
  fetch: typeof globalThis.fetch;
  after(milliseconds: number, work: () => void): () => void;
}

/** One stream at a time: each attempt replaces the one before it and keeps the applied cursor. */
class Channel {
  private attempt = new AbortController();
  private closed = false;
  private live: boolean | undefined;
  private connected = false;
  private expired = false;
  private retryMs = 1000;
  private cursor: number | undefined;
  private session: string | undefined;
  private cancelRetry: (() => void) | undefined;
  private cancelQuiet: (() => void) | undefined;

  constructor(
    private readonly consumer: EventConsumer,
    private readonly environment: Environment,
  ) {}

  open(): void {
    this.drop();
    this.report(false);
    void this.run((this.attempt = new AbortController()));
  }

  retry(): void {
    if (this.closed) return;
    this.retryMs = 1000;
    this.open();
  }

  close(): void {
    this.closed = true;
    this.drop();
  }

  private drop(): void {
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.cancelQuiet?.();
    this.attempt.abort();
  }

  private report(live: boolean): void {
    if (live !== this.live) this.consumer.connection?.((this.live = live));
  }

  private heard(attempt: AbortController): void {
    this.cancelQuiet?.();
    this.cancelQuiet = this.environment.after(quietMs, () => {
      this.report(false);
      attempt.abort();
    });
  }

  private async run(attempt: AbortController): Promise<void> {
    try {
      this.heard(attempt);
      await this.stream(attempt);
    } catch {
      // A broken connection preserves the last applied cursor for the next attempt.
    }
    // A replaced or closed attempt leaves the next step to its successor.
    if (this.closed || attempt !== this.attempt) return;
    this.cancelQuiet?.();
    this.report(false);
    this.cancelRetry = this.environment.after(this.retryMs, () => {
      this.cancelRetry = undefined;
      this.open();
    });
    this.retryMs = Math.min(this.retryMs * 2, 30000);
  }

  private request(path: string, signal: AbortSignal, headers?: Record<string, string>) {
    return this.environment.fetch(path, {
      credentials: 'same-origin',
      signal,
      ...(headers ? { headers } : {}),
    });
  }

  private async snapshot({ signal }: AbortController): Promise<void> {
    const response = await this.request('/v1/session', signal);
    if (signal.aborted || this.terminal(response)) return;
    if (!response.ok) throw new Error('Snapshot unavailable');
    const snapshot = (await response.json()) as Snapshot;
    if (signal.aborted) return;
    this.consumer.snapshot(snapshot, this.expired);
    this.expired = false;
    this.cursor = snapshot.watermark;
    this.session = snapshot.session.id;
  }

  private async stream(attempt: AbortController): Promise<void> {
    const { signal } = attempt;
    const fresh = this.cursor === undefined;
    if (fresh) await this.snapshot(attempt);
    if (signal.aborted) return;
    const response = await this.request('/v1/events', signal, {
      'Last-Event-ID': String(this.cursor),
    });
    if (signal.aborted) return;
    if (response.status === 410) {
      // The position expired. Take a new snapshot; the backoff stops a tight loop.
      this.cursor = undefined;
      this.expired = true;
      throw new Error('Event position expired');
    }
    if (this.terminal(response)) return;
    if (!response.ok || !response.body) throw new Error('Events unavailable');
    this.report(true);
    // A fresh snapshot already decided what to read again; only a kept cursor may have gaps.
    if (this.connected && !fresh) this.consumer.reconnected?.();
    this.connected = true;
    await consume(
      response.body,
      signal,
      () => this.heard(attempt),
      (event) => this.apply(event),
    );
  }

  private apply(event: Event | FolderEvent): void {
    if (!Number.isSafeInteger(event.seq) || event.seq <= this.cursor!) return;
    // A selection made elsewhere is announced under the newly selected session. A folder event has
    // no session at all.
    if (!folderWide.has(event.type) && (event as Event).sessionId !== this.session) return;
    this.consumer.event(event);
    this.cursor = event.seq;
    this.retryMs = 1000;
  }

  private terminal(response: Response): boolean {
    if (![400, 401, 403, 410].includes(response.status)) return false;
    if (response.status === 401 || response.status === 403) this.consumer.signIn?.();
    else this.consumer.reload();
    this.close();
    return true;
  }
}

async function consume(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  heard: () => void,
  apply: (event: Event | FolderEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done || signal.aborted) return;
      heard();
      buffer += decoder.decode(chunk.value, { stream: true });
      let boundary: number;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame.split('\n').find((line) => line.startsWith('data: '));
        if (!data) continue;
        apply(JSON.parse(data.slice(6)) as Event | FolderEvent);
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
