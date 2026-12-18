import type { ClientPorts } from '../client/ports';
import type { CallStatus, ClientLink } from '@ovh/core/contracts';
import { returnsAfterSignIn } from './paths';

export function signInPath(path = ''): string {
  return returnsAfterSignIn(path)
    ? `/auth/login?returnTo=${encodeURIComponent(path)}`
    : '/auth/login';
}

export function connectBrowser(
  events: Parameters<ClientPorts['connect']>[0],
  environment: {
    href: string;
    Socket: typeof WebSocket;
    signIn?: () => void;
    checkAuth?: () => Promise<number>;
  } = {
    href: location.href,
    Socket: WebSocket,
    signIn: () => location.assign(signInPath(location.pathname)),
    checkAuth: async () => (await fetch('/auth/session', { credentials: 'same-origin' })).status,
  },
): ClientLink {
  const url = new URL('/v1/audio', environment.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const Socket = environment.Socket;
  const socket = new Socket(url, 'ovh.audio.v1');
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => events.open();
  socket.onclose = (event) => {
    if (event?.code === 4401) environment.signIn?.();
    events.closed();
  };
  socket.onerror = () => {
    events.closed();
    void environment
      .checkAuth?.()
      .then((status) => {
        if (status === 401) environment.signIn?.();
      })
      .catch(() => {});
  };
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) =>
    events.data(typeof data === 'string' ? data : new Uint8Array(data));
  return {
    send(data) {
      const bytes = typeof data === 'string' ? data.length * 3 : data.byteLength;
      if (socket.readyState !== Socket.OPEN || socket.bufferedAmount + bytes > 8 * 1024 * 1024)
        return false;
      socket.send(typeof data === 'string' ? data : new Uint8Array(data));
      return true;
    },
    close: () => socket.close(),
  };
}

export const browserScheduler = {
  random: Math.random,
  after(milliseconds: number, work: () => void): () => void {
    const timer = setTimeout(work, milliseconds);
    return () => clearTimeout(timer);
  },
};

/** Use the existing status endpoint when the audio protocol has no app ping. */
export async function checkBrowserConnection(fetch = globalThis.fetch): Promise<boolean> {
  const response = await fetch('/v1/call', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) return false;
  const { call } = (await response.json()) as CallStatus;
  return call !== null && call.state !== 'disconnected';
}

/** Radio loss need not close a browser socket. Keep this watch across retries. */
export function watchBrowserNetwork(
  changed: (online: boolean, stale?: boolean) => void,
  environment: Pick<
    Window,
    'addEventListener' | 'removeEventListener' | 'navigator' | 'document'
  > = globalThis,
  now: () => number = Date.now,
): () => void {
  let hiddenAt = environment.document?.visibilityState === 'hidden' ? now() : undefined;
  const update = () => changed(environment.navigator?.onLine !== false);
  const hidden = () => {
    hiddenAt ??= now();
  };
  const returned = () => {
    const stale = hiddenAt !== undefined && now() - hiddenAt > 5000;
    hiddenAt = undefined;
    changed(environment.navigator?.onLine !== false, stale);
  };
  const visible = () => {
    if (environment.document.visibilityState === 'hidden') hidden();
    else returned();
  };
  environment.addEventListener?.('online', update);
  environment.addEventListener?.('offline', update);
  environment.document?.addEventListener('visibilitychange', visible);
  environment.addEventListener?.('pagehide', hidden);
  environment.addEventListener?.('pageshow', returned);
  update();
  return () => {
    environment.removeEventListener?.('online', update);
    environment.removeEventListener?.('offline', update);
    environment.document?.removeEventListener('visibilitychange', visible);
    environment.removeEventListener?.('pagehide', hidden);
    environment.removeEventListener?.('pageshow', returned);
  };
}
