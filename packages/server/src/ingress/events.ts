import { CursorExpired } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { Event, SessionId } from '@ovh/core/contracts';

/** Subscribe and replay synchronously, with one monotonically increasing cursor. */
export function eventStream(
  store: Store,
  after: number,
  signal: AbortSignal,
  options: {
    limit?: number;
    sessionId?: SessionId;
    currentSession?: () => SessionId;
    watch?: (expired: () => void) => () => void;
  } = {},
): Response {
  const backlog = store.events(
    after,
    options.limit === undefined ? Number.MAX_SAFE_INTEGER : options.limit + 1,
    options.currentSession?.() ?? options.sessionId,
  );
  if (options.limit !== undefined && backlog.length > options.limit)
    throw new CursorExpired('Event replay limit exceeded; fully reload this page');
  let unsubscribe: (() => void) | undefined;
  let unwatch: (() => void) | undefined;
  let removeAbort: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(': connected\n\n'));
      let cursor = after;
      const send = (event: Event) => {
        if (
          event.seq <= cursor ||
          ((options.currentSession || options.sessionId) &&
            event.sessionId !== (options.currentSession?.() ?? options.sessionId))
        )
          return;
        controller.enqueue(
          new TextEncoder().encode(
            `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
          ),
        );
        cursor = event.seq;
      };
      backlog.forEach(send);
      unsubscribe = store.subscribe(send);
      const abort = () => {
        unsubscribe?.();
        unwatch?.();
        removeAbort?.();
        controller.close();
      };
      signal.addEventListener('abort', abort, { once: true });
      removeAbort = () => signal.removeEventListener('abort', abort);
      unwatch = options.watch?.(abort);
      if (signal.aborted) abort();
    },
    cancel() {
      unsubscribe?.();
      removeAbort?.();
      unwatch?.();
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
}
