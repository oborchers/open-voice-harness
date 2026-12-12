import { CursorExpired } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { Event, SessionId } from '@ovh/core/contracts';

interface StreamOptions {
  limit?: number;
  sessionId?: SessionId;
  currentSession?: () => SessionId;
  watch?: (expired: () => void) => () => void;
}

function eventFrame(event: Event): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** Read committed events on demand. A slow reader retains a cursor, never a queue of events. */
export function eventStream(
  store: Store,
  after: number,
  signal: AbortSignal,
  options: StreamOptions = {},
): Response {
  const session = () => options.currentSession?.() ?? options.sessionId;
  store.validateCursor(after);
  if (options.limit !== undefined && store.replayExceeds(after, options.limit, session()))
    throw new CursorExpired(
      'Event replay limit exceeded; GET /v1/session for a new snapshot, then reconnect with its watermark',
    );
  const encoder = new TextEncoder();
  let cursor = after;
  let connected = false;
  let closed = false;
  let wake: (() => void) | undefined;
  const unsubscribe = store.subscribe(() => wake?.());
  let unwatch: (() => void) | undefined;
  let abort: (() => void) | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    unwatch?.();
    if (abort) signal.removeEventListener('abort', abort);
    wake?.();
  };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        abort = () => {
          if (closed) return;
          cleanup();
          controller.close();
        };
        signal.addEventListener('abort', abort, { once: true });
        unwatch = options.watch?.(abort);
        if (closed) unwatch?.();
        else if (signal.aborted) abort();
      },
      async pull(controller) {
        if (!connected) {
          connected = true;
          controller.enqueue(encoder.encode(': connected\n\n'));
          return;
        }
        while (!closed) {
          try {
            const event = store.events(cursor, 1, session())[0];
            if (event) {
              cursor = event.seq;
              controller.enqueue(encoder.encode(eventFrame(event)));
              return;
            }
            cursor = store.watermark();
          } catch (error) {
            cleanup();
            if (error instanceof CursorExpired) controller.close();
            else controller.error(error);
            return;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      },
      cancel: cleanup,
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
}
