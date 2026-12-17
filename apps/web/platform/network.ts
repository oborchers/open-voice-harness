import type { ClientPorts } from '../client/ports';
import type { ClientLink } from '@ovh/core/contracts';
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
