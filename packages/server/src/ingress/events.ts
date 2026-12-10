import type { Store } from '@ovh/core';
import type { Event } from '@ovh/core/contracts';

/** Subscribe and replay synchronously, with one monotonically increasing cursor. */
export function eventStream(store: Store, after: number, signal: AbortSignal): Response {
  const backlog = store.events(after);
  let unsubscribe: (() => void) | undefined;
  let removeAbort: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(': connected\n\n'));
      let cursor = after;
      const send = (event: Event) => {
        if (event.seq <= cursor) return;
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
        controller.close();
      };
      signal.addEventListener('abort', abort, { once: true });
      removeAbort = () => signal.removeEventListener('abort', abort);
      if (signal.aborted) abort();
    },
    cancel() {
      unsubscribe?.();
      removeAbort?.();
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
