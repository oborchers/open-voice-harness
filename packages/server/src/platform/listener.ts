import type { AudioRelay, ClientLink } from '@ovh/core/contracts';

export function listen(
  hostname: string,
  port: number,
  fetch: (request: Request, peer?: string) => Promise<Response>,
  audio?: {
    relay: AudioRelay;
    authorize: (request: Request) => Response | undefined;
    watch?: (request: Request, expired: () => void) => () => void;
  },
) {
  const links = new Map<
    Bun.ServerWebSocket<Request>,
    { link: ClientLink; cancel: () => void; drain: () => void }
  >();
  return Bun.serve<Request>({
    hostname,
    port,
    idleTimeout: 0,
    // Accommodate the maximum 100 MiB upload after base64 encoding. Ingress enforces profile limits.
    maxRequestBodySize: 140 * 1024 * 1024,
    fetch(request, server) {
      if (new URL(request.url).pathname !== '/v1/audio' || !audio)
        return fetch(request, server.requestIP(request)?.address);
      const rejected = audio.authorize(request);
      if (rejected) return rejected;
      const protocols = request.headers
        .get('sec-websocket-protocol')
        ?.split(',')
        .map((part) => part.trim());
      if (!protocols?.includes('ovh.audio.v1'))
        return new Response('Audio subprotocol required', { status: 400 });
      if (
        server.upgrade(request, {
          data: request,
          headers: { 'Sec-WebSocket-Protocol': 'ovh.audio.v1' },
        })
      )
        return;
      return new Response('WebSocket upgrade required', { status: 400 });
    },
    websocket: {
      maxPayloadLength: 65536,
      backpressureLimit: 192000,
      closeOnBackpressureLimit: true,
      open(socket) {
        let revoked = false;
        const { link, drain } = audioLink(socket, () => (revoked ? 4401 : 1000));
        const cancel =
          audio!.watch?.(socket.data, () => {
            revoked = true;
            audio!.relay.revoke(link);
            socket.close(4401, 'Sign-in expired');
          }) ?? (() => {});
        links.set(socket, { link, cancel, drain });
        audio!.relay.attach(link);
      },
      drain(socket) {
        links.get(socket)?.drain();
      },
      message(socket, data) {
        audio!.relay.receive(
          links.get(socket)!.link,
          typeof data === 'string' ? data : new Uint8Array(data),
        );
      },
      close(socket) {
        const entry = links.get(socket);
        if (entry) {
          entry.cancel();
          audio!.relay.detach(entry.link);
        }
        links.delete(socket);
      },
    },
  });
}

/** Bun has accepted a negative send result and will flush it before the next drain. */
function audioLink(socket: Bun.ServerWebSocket<Request>, closeCode: () => number) {
  const backlog: { data: string | Uint8Array; bytes: number }[] = [];
  let queuedBytes = 0;
  const canSend = () => socket.getBufferedAmount() <= 96000;
  const drain = () => {
    let sent = 0;
    for (const { data, bytes } of backlog) {
      if (!canSend()) break;
      if (socket.send(data) === 0) {
        socket.close();
        break;
      }
      queuedBytes -= bytes;
      sent++;
    }
    backlog.splice(0, sent);
  };
  const link: ClientLink = {
    send(data) {
      if (socket.readyState !== WebSocket.OPEN) return false;
      if (!backlog.length && canSend()) return socket.send(data) !== 0;
      const bytes = typeof data === 'string' ? data.length * 3 : data.byteLength;
      if (queuedBytes + bytes > 16 * 1024 * 1024) return false;
      queuedBytes += bytes;
      backlog.push({ data, bytes });
      return true;
    },
    close: () => socket.close(closeCode()),
  };
  return { link, drain };
}
