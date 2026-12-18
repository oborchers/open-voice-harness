import { diagnosticMessage, redactDiagnostic } from '@ovh/core/contracts';
import { rememberDiagnosticSecret } from './diagnostic-secrets';
import { LiveConnectionRejected, liveHttpRejected } from '@ovh/core/contracts';
import type {
  LiveAuthorization,
  LiveHttpRequest,
  LiveSocket,
  LiveSocketEvents,
  LiveSocketFactory,
  LiveSocketOptions,
  Scheduler,
} from '@ovh/core/contracts';

export const scheduler: Scheduler = {
  random: Math.random,
  after(milliseconds, work) {
    const timer = setTimeout(work, milliseconds);
    timer.unref();
    return () => clearTimeout(timer);
  },
};
function authorizationHeaders(authorization: LiveAuthorization, key: string) {
  return { [authorization.header]: (authorization.prefix ?? '') + key };
}

export function liveSockets(options: LiveSocketOptions): LiveSocketFactory {
  return {
    open(events) {
      const key = options.authorization.secret();
      return typeof key === 'string'
        ? openSocket(options, events, key)
        : deferredSocket(key, options, events);
    },
  };
}

export async function liveHttp(request: LiveHttpRequest): Promise<Response> {
  const key = await request.authorization.secret();
  request.signal?.throwIfAborted();
  if (!key) throw new LiveConnectionRejected('Configured API key reference is missing');
  rememberDiagnosticSecret(key);
  request.authorized?.();
  return fetch(request.url, {
    method: 'POST',
    headers: {
      ...authorizationHeaders(request.authorization, key),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(request.body),
    ...(request.signal ? { signal: request.signal } : {}),
  });
}

export class LiveCatalogError extends Error {
  constructor(
    readonly status: number,
    readonly invalidKey = false,
  ) {
    super('Live model lookup failed');
  }
}

async function catalogError(
  response: Response,
  invalidKey: ((body: unknown) => boolean) | undefined,
) {
  if (response.status === 400 && invalidKey) {
    const body: unknown = await response.json().catch(() => undefined);
    return new LiveCatalogError(400, invalidKey(body));
  }
  await response.body?.cancel();
  return new LiveCatalogError(response.status);
}

export async function liveCatalogGet(
  url: string,
  authorization: LiveAuthorization,
  signal: AbortSignal,
  invalidKey?: (body: unknown) => boolean,
): Promise<unknown> {
  const key = await authorization.secret();
  signal.throwIfAborted();
  const response = await fetch(url, {
    ...(key ? { headers: authorizationHeaders(authorization, key) } : {}),
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw await catalogError(response, invalidKey);
  return response.json();
}

function openSocket(options: LiveSocketOptions, events: LiveSocketEvents, key: string): LiveSocket {
  if (!key) throw new LiveConnectionRejected('Configured Live API key reference is missing');
  rememberDiagnosticSecret(key);
  // lib.dom's overload hides Bun's header option. Keep that runtime bridge here.
  const Socket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const ws = new Socket(options.url, { headers: authorizationHeaders(options.authorization, key) });
  ws.binaryType = 'arraybuffer';
  let cancelClose: (() => void) | undefined;
  ws.onopen = () => events.open();
  ws.onmessage = ({ data }) =>
    events.message(data instanceof ArrayBuffer ? new TextDecoder().decode(data) : String(data));
  ws.onerror = (event) => {
    // Bun reports a rejected HTTP upgrade as an ErrorEvent; the close code is 1006.
    const message =
      event instanceof ErrorEvent ? redactDiagnostic(event.message, [key]) : 'WebSocket error';
    const match = /Expected 101 status code: (\d{3})$/.exec(message);
    const status = match ? Number(match[1]) : undefined;
    events.error(status !== undefined && liveHttpRejected(status) ? 'rejected' : undefined, {
      message,
      ...(status === undefined ? {} : { status }),
    });
  };
  ws.onclose = ({ code }) => {
    cancelClose?.();
    events.closed(code);
  };
  return {
    send(data) {
      // A queued send is accepted once. Never resend it after drain.
      if (ws.readyState !== WebSocket.OPEN) return false;
      ws.send(data);
      return true;
    },
    close() {
      if (!options.closeGraceMs || cancelClose || ws.readyState !== WebSocket.OPEN) {
        ws.close();
        return;
      }
      cancelClose = scheduler.after(options.closeGraceMs, () => ws.close());
    },
  };
}

function deferredSocket(
  key: Promise<string>,
  options: LiveSocketOptions,
  events: LiveSocketEvents,
): LiveSocket {
  let socket: LiveSocket | undefined;
  let closed = false;
  void key
    .then((value) => {
      if (!closed) socket = openSocket(options, events, value);
    })
    .catch((error: unknown) => {
      if (!closed)
        events.error(error instanceof LiveConnectionRejected ? 'rejected' : undefined, {
          message: diagnosticMessage(error),
        });
    });
  return {
    send: (data) => socket?.send(data) ?? false,
    close() {
      closed = true;
      socket?.close();
    },
  };
}
