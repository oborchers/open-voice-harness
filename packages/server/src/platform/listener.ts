import type { AudioRelay, ClientLink } from '@ovh/core/contracts';

export function listen(
  hostname: string,
  port: number,
  fetch: (request: Request) => Promise<Response>,
  audio?: { relay: AudioRelay; authorize: (request: Request) => Response | undefined },
) {
  const links = new Map<Bun.ServerWebSocket<undefined>, ClientLink>();
  return Bun.serve<undefined>({
    hostname,
    port,
    idleTimeout: 0,
    fetch(request, server) {
      if (new URL(request.url).pathname !== '/v1/audio' || !audio) return fetch(request);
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
          data: undefined,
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
        const link: ClientLink = {
          send(data) {
            if (socket.getBufferedAmount() > 96000) return false;
            return socket.send(data) !== 0;
          },
          close: () => socket.close(),
        };
        links.set(socket, link);
        audio!.relay.attach(link);
      },
      message(socket, data) {
        audio!.relay.receive(
          links.get(socket)!,
          typeof data === 'string' ? data : new Uint8Array(data),
        );
      },
      close(socket) {
        const link = links.get(socket);
        if (link) audio!.relay.detach(link);
        links.delete(socket);
      },
    },
  });
}
