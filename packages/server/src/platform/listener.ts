import type { AudioRelay, ClientLink } from '@ovh/core/contracts';

interface AudioListener {
  relay: AudioRelay;
  idleSeconds?: number | undefined;
  authorize(request: Request, peer?: string): AudioAccess | Promise<AudioAccess>;
  valid?(request: Request): boolean;
  watch?(request: Request, expired: () => void): () => void;
}
type AudioAccess = { localBrowser: boolean; caller: string } | Response;
interface AudioUpgrade {
  request: Request;
  localBrowser: boolean;
  caller: string;
}
type Links = Map<
  Bun.ServerWebSocket<AudioUpgrade>,
  {
    link: ClientLink;
    cancel: () => void;
    drain: () => void;
    valid: () => boolean;
  }
>;

export function listen(
  hostname: string,
  port: number,
  fetch: (request: Request, peer?: string) => Promise<Response>,
  audio?: AudioListener,
) {
  const links: Links = new Map();
  const idleSeconds = audio?.idleSeconds ?? 60;
  return Bun.serve<AudioUpgrade>({
    hostname,
    port,
    idleTimeout: 0,
    // Accommodate the maximum 100 MiB upload after base64 encoding. Ingress enforces profile limits.
    maxRequestBodySize: 140 * 1024 * 1024,
    async fetch(request, server) {
      if (new URL(request.url).pathname !== '/v1/audio' || !audio)
        return fetch(request, server.requestIP(request)?.address);
      const access = await audio.authorize(request, server.requestIP(request)?.address);
      if (access instanceof Response) return access;
      const protocols = request.headers
        .get('sec-websocket-protocol')
        ?.split(',')
        .map((part) => part.trim());
      if (!protocols?.includes('ovh.audio.v1'))
        return new Response('Audio subprotocol required', { status: 400 });
      if (
        server.upgrade(request, {
          data: { request, ...access },
          headers: { 'Sec-WebSocket-Protocol': 'ovh.audio.v1' },
        })
      )
        return;
      return new Response('WebSocket upgrade required', { status: 400 });
    },
    websocket: {
      idleTimeout: idleSeconds,
      sendPings: idleSeconds > 0,
      maxPayloadLength: 65536,
      backpressureLimit: 192000,
      closeOnBackpressureLimit: true,
      open(socket) {
        openAudio(socket, audio!, links);
      },
      drain(socket) {
        links.get(socket)?.drain();
      },
      message(socket, data) {
        const entry = links.get(socket);
        if (!entry?.valid()) return;
        audio!.relay.receive(entry.link, typeof data === 'string' ? data : new Uint8Array(data));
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

function openAudio(socket: Bun.ServerWebSocket<AudioUpgrade>, audio: AudioListener, links: Links) {
  let revoked = false;
  const revoke = () => {
    if (revoked) return;
    revoked = true;
    const active = links.get(socket);
    if (active) audio.relay.revoke(active.link);
    socket.close(4401, 'Sign-in expired');
  };
  const valid = () => {
    if (!revoked && audio.valid?.(socket.data.request) !== false) return true;
    revoke();
    return false;
  };
  const { link, drain } = audioLink(socket, () => (revoked ? 4401 : 1000), valid);
  const cancel = audio.watch?.(socket.data.request, revoke) ?? (() => {});
  if (!valid()) {
    cancel();
    return;
  }
  links.set(socket, { link, cancel, drain, valid });
  audio.relay.attach(link);
}

/** Bun has accepted a negative send result and will flush it before the next drain. */
function audioLink(
  socket: Bun.ServerWebSocket<AudioUpgrade>,
  closeCode: () => number,
  valid: () => boolean,
) {
  const backlog: { data: string | Uint8Array; bytes: number }[] = [];
  let queuedBytes = 0;
  const canSend = () => socket.getBufferedAmount() <= 96000;
  const drain = () => {
    if (!valid()) return;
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
    localBrowser: socket.data.localBrowser,
    caller: socket.data.caller,
    userAgent: socket.data.request.headers.get('user-agent')?.slice(0, 512) ?? '',
    send(data) {
      if (socket.readyState !== WebSocket.OPEN || !valid()) return false;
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

export async function probePorts(
  targets: readonly { host: string; port: number }[],
): Promise<boolean[]> {
  const listeners: ReturnType<typeof listen>[] = [];
  try {
    return targets.map(({ host, port }) => {
      try {
        listeners.push(
          listen(host, port, () => Promise.resolve(new Response(null, { status: 503 }))),
        );
        return true;
      } catch {
        return false;
      }
    });
  } finally {
    await Promise.all(listeners.map((listener) => listener.stop(true)));
  }
}

export function closeOnTermination(close: () => void): () => void {
  const stop = (signal: NodeJS.Signals) => {
    close();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return () => {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  };
}
