import { InputError } from '@ovh/core/contracts';
import type { EffectiveConfig } from '@ovh/core/contracts';
import { principal, type RequestIdentity } from './credentials';
import { CursorExpired, ownsResource } from '@ovh/core';
import type { EventScope, Store } from '@ovh/core';
import { textPage, type Event, type JsonValue, type SessionId } from '@ovh/core/contracts';

interface StreamOptions {
  limit?: number;
  sessionId?: SessionId;
  currentSession?: () => SessionId;
  scope?: EventScope;
  valid?: () => boolean;
  watch?: (expired: () => void) => () => void;
}

function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function project(event: Event, own: NonNullable<EventScope['own']>): Event | undefined {
  if (event.type !== 'record.changed') return;
  const record = fields(event.data);
  const detail = fields(record['data']);
  const id = record['id'];
  if (typeof id !== 'string') return;
  if (id.startsWith('task_') && ownsResource(own.owner, detail['requester'])) {
    const output = typeof detail['output'] === 'string' ? detail['output'] : '';
    return {
      ...event,
      data: {
        id,
        state: record['state'] ?? null,
        data: {
          agent: detail['agent'] ?? null,
          title: detail['title'] ?? null,
          output: textPage(output, 0, 16000).text,
          outputTruncated: output.length > 16000,
        },
      },
    };
  }
  if (id.startsWith('msg_') && ownsResource(own.principal, detail['principal']))
    return {
      ...event,
      data: {
        id,
        state: record['state'] ?? null,
        data: {
          type: detail['type'] ?? null,
          text: detail['text'] ?? null,
          answer: detail['answer'] ?? null,
        },
      },
    };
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
  const session = options.currentSession?.() ?? options.sessionId;
  store.validateCursor(after);
  if (
    options.limit !== undefined &&
    store.replayExceeds(after, options.limit, session, options.scope)
  )
    throw new CursorExpired(
      options.scope?.own
        ? 'Event replay limit exceeded; reconnect without a cursor and reconcile known messages and tasks'
        : 'Event replay limit exceeded; GET /v1/session for a new snapshot, then reconnect with its watermark',
    );
  const stream = eventBody(store, after, signal, options);
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
}

function eventBody(store: Store, after: number, signal: AbortSignal, options: StreamOptions) {
  const session = () => options.currentSession?.() ?? options.sessionId;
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
  return new ReadableStream<Uint8Array>(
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
        else if (signal.aborted || options.valid?.() === false) abort();
      },
      async pull(controller) {
        if (options.valid?.() === false) {
          abort?.();
          return;
        }
        if (!connected) {
          connected = true;
          controller.enqueue(encoder.encode(': connected\n\n'));
          return;
        }
        while (!closed) {
          try {
            const event = store.events(cursor, 1, session(), options.scope)[0];
            if (event) {
              cursor = event.seq;
              const own = options.scope?.own;
              const visible = own ? project(event, own) : event;
              if (!visible) continue;
              if (options.valid?.() === false) {
                abort?.();
                return;
              }
              controller.enqueue(encoder.encode(eventFrame(visible)));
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
}

function cursor(request: Request, url: URL, watermark: number): number {
  const raw =
    request.headers.get('last-event-id') ?? url.searchParams.get('after') ?? String(watermark);
  if (!/^\d+$/.test(raw)) throw new InputError('Invalid event cursor');
  return Number(raw);
}
export function readEvents(
  request: Request,
  url: URL,
  options: { store: Store; sessionId: SessionId; config: EffectiveConfig; conversations?: object },
  identity: RequestIdentity,
  current: () => SessionId,
): Response {
  const store = options.store;
  const folder = store.session(options.sessionId).folder;
  const own =
    identity.kind === 'local-token'
      ? { owner: identity.owner, principal: principal(identity) }
      : undefined;
  return eventStream(store, cursor(request, url, store.watermark()), request.signal, {
    limit: options.config.values.profile.event_replay_limit ?? 10000,
    scope: {
      folder,
      ...(options.conversations && identity.kind === 'operator'
        ? { conversationTitles: true, inbox: true }
        : {}),
      ...(own ? { own } : {}),
    },
    ...(identity.kind === 'operator'
      ? { currentSession: options.conversations ? current : () => options.sessionId }
      : {}),
    ...(identity.kind !== 'local' ? { valid: identity.valid, watch: identity.watch } : {}),
  });
}
