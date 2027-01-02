import { InvalidInput } from '@ovh/core/contracts';
import type { EffectiveConfig, Scheduler } from '@ovh/core/contracts';
import { principal, type RequestIdentity } from './credentials';
import { CursorExpired, ownsResource } from '@ovh/core';
import type { EventScope, Store } from '@ovh/core';
import { textPage, type Event, type FolderEvent } from '@ovh/core/contracts';
import type { JsonValue, SessionId } from '@ovh/core/contracts';

interface StreamOptions {
  limit?: number;
  sessionId?: SessionId;
  currentSession?: () => SessionId;
  scope?: EventScope;
  valid?: () => boolean;
  watch?: (expired: () => void) => () => void;
  /** Lets an idle stream ping, so a client can tell silence from a lost connection. */
  scheduler?: Scheduler | undefined;
}

const pingMs = 15_000;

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

function eventFrame(event: Event | FolderEvent): string {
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

interface FrameReader {
  closed(): boolean;
  /** The next event this reader may see, or nothing while there is none. */
  read(): string | undefined;
  sleep(): Promise<void>;
  wake(): void;
}

/** The next frame to send: an event, or a ping after 15 s of silence. Nothing once closed. */
async function nextFrame(reader: FrameReader, scheduler: Scheduler | undefined) {
  // Events this reader may not see leave the silence, and so the timer, running.
  let silent = false;
  let cancel: (() => void) | undefined;
  try {
    while (!reader.closed()) {
      const frame = reader.read();
      if (frame !== undefined) return frame;
      if (silent) return ': ping\n\n';
      cancel ??= scheduler?.after(pingMs, () => {
        silent = true;
        reader.wake();
      });
      await reader.sleep();
    }
  } finally {
    cancel?.();
  }
}

/** One sleeper at a time; waking with none asleep does nothing. */
function wakeable() {
  let resume: (() => void) | undefined;
  return {
    sleep: () =>
      new Promise<void>((resolve) => {
        resume = () => {
          resume = undefined;
          resolve();
        };
      }),
    wake: () => resume?.(),
  };
}

function eventBody(store: Store, after: number, signal: AbortSignal, options: StreamOptions) {
  const session = () => options.currentSession?.() ?? options.sessionId;
  const encoder = new TextEncoder();
  let cursor = after;
  let connected = false;
  let closed = false;
  const waiter = wakeable();
  const unsubscribe = store.subscribe(waiter.wake);
  const unsubscribeFolder = store.workspace.subscribe(waiter.wake);
  let unwatch: (() => void) | undefined;
  let abort: (() => void) | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    unsubscribeFolder();
    unwatch?.();
    if (abort) signal.removeEventListener('abort', abort);
    waiter.wake();
  };
  const reader: FrameReader = {
    closed: () => closed,
    read() {
      for (;;) {
        const event = store.workspace.feed(cursor, 1, session(), options.scope)[0];
        if (!event) {
          cursor = store.watermark();
          return;
        }
        cursor = event.seq;
        const own = options.scope?.own;
        // A scope of the sender's own records takes no folder events, so each one is projected.
        const visible = own && 'sessionId' in event ? project(event, own) : event;
        if (visible) return eventFrame(visible);
      }
    },
    ...waiter,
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
        try {
          const frame = await nextFrame(reader, options.scheduler);
          if (frame === undefined) return;
          if (options.valid?.() === false) abort?.();
          else controller.enqueue(encoder.encode(frame));
        } catch (error) {
          cleanup();
          if (error instanceof CursorExpired) controller.close();
          else controller.error(error);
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
  if (!/^\d+$/.test(raw))
    throw new InvalidInput('Invalid event cursor: field cursor must be a whole number');
  return Number(raw);
}
export function readEvents(
  request: Request,
  url: URL,
  options: {
    store: Store;
    sessionId: SessionId;
    config: EffectiveConfig;
    conversations?: object;
    eventScheduler?: Scheduler | undefined;
    canvas?: { enabled(): boolean } | undefined;
  },
  identity: RequestIdentity,
  current: () => SessionId,
): Response {
  // The user of the browser, signed in or on an open loopback server. Agents get no folder events.
  const user = identity.kind === 'operator' || identity.kind === 'local';
  const store = options.store;
  const folder = store.session(options.sessionId).folder;
  const own =
    identity.kind === 'local-token'
      ? { owner: identity.owner, principal: principal(identity) }
      : undefined;
  return eventStream(store, cursor(request, url, store.watermark()), request.signal, {
    limit: options.config.values.profile.event_replay_limit ?? 10000,
    scheduler: options.eventScheduler,
    scope: {
      folder,
      ...(options.conversations && identity.kind === 'operator'
        ? { conversations: true, inbox: true }
        : {}),
      ...(own ? { own } : {}),
      // All folder events are the canvas's. Switching the preview off also stops open streams.
      get folderEvents() {
        return user && options.canvas?.enabled() === true;
      },
    },
    ...(identity.kind === 'operator'
      ? { currentSession: options.conversations ? current : () => options.sessionId }
      : {}),
    ...(identity.kind !== 'local' ? { valid: identity.valid, watch: identity.watch } : {}),
  });
}
