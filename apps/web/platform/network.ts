import type { ClientPorts } from '../client/ports';
import type { ClientLink } from '@ovh/core/contracts';

export function connectBrowser(
  events: Parameters<ClientPorts['connect']>[0],
  environment?: { href: string; Socket: typeof WebSocket },
): ClientLink {
  const url = new URL('/v1/audio', environment?.href ?? location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const Socket = environment?.Socket ?? WebSocket;
  const socket = new Socket(url, 'ovh.audio.v1');
  socket.binaryType = 'arraybuffer';
  socket.onopen = () => events.open();
  socket.onclose = () => events.closed();
  socket.onerror = () => events.closed();
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) =>
    events.data(typeof data === 'string' ? data : new Uint8Array(data));
  return {
    send(data) {
      if (socket.readyState !== Socket.OPEN || socket.bufferedAmount > 96000) return false;
      socket.send(typeof data === 'string' ? data : new Uint8Array(data));
      return true;
    },
    close: () => socket.close(),
  };
}

export const browserScheduler = {
  after(milliseconds: number, work: () => void): () => void {
    const timer = setTimeout(work, milliseconds);
    return () => clearTimeout(timer);
  },
};
