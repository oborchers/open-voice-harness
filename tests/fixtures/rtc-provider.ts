import { LiveConnectionRejected } from '@ovh/core/contracts';
import type {
  LiveSocket,
  LiveSocketEvents,
  LiveSocketFactory,
  WebRtcProvider,
  WebRtcSession,
} from '@ovh/core/contracts';

/** The answer of the socket-backed provider. `rtcPage` replaces it with a real one in a browser. */
export const fixtureSdpAnswer = 'v=0\r\no=fixture 0 0 IN IP4 127.0.0.1\r\ns=fixture\r\n';

type Started = { id?: string; expires_at?: number; store?: unknown };
type Deliver = (events: LiveSocketEvents) => void;

/**
 * Drives a scripted provider socket over the WebRTC path. Creating the session hands the fake the
 * session payload as `session.start` and waits for its `session.started`, so a fake that delays or
 * withholds it still delays readiness. The same connection then becomes the sideband. A later
 * attach opens a new connection without a second start, like the provider's attach route.
 */
export function socketWebRtc(factory: LiveSocketFactory): WebRtcProvider {
  async function create(
    session: object,
    signal?: AbortSignal,
    authorized?: () => void,
  ): Promise<WebRtcSession> {
    authorized?.();
    const first = connection(factory, session, signal);
    const { id, expires_at: expiresAt, store } = await first.opened;
    let unattached: typeof first | undefined = first;
    return {
      answer: fixtureSdpAnswer,
      ...(id ? { id } : {}),
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(typeof store === 'boolean' ? { recordingEnabled: store } : {}),
      async attach(events, abort) {
        const link = unattached ?? connection(factory, undefined, abort);
        unattached = undefined;
        link.listen(events);
        await link.opened;
        return link.socket;
      },
      close(finalized) {
        const link = unattached;
        unattached = undefined;
        link?.listen({
          open() {},
          message: (data) => finalized?.(data),
          error() {},
          closed() {},
        });
        link?.socket.send(JSON.stringify({ type: 'session.close' }));
        link?.socket.close();
        return Promise.resolve();
      },
    };
  }
  return {
    create: (session, _offer, signal, authorized) => create(session, signal, authorized),
    fork: (_source, session, _offer, signal, authorized) => create(session, signal, authorized),
  };
}

/** One fake connection. Events before the sideband listens are held for it. */
function connection(factory: LiveSocketFactory, start?: object, signal?: AbortSignal) {
  const held: Deliver[] = [];
  let target: LiveSocketEvents | undefined;
  const deliver = (work: Deliver) => (target ? work(target) : void held.push(work));
  let resolve!: (value: Started) => void;
  let reject!: (error: Error) => void;
  let settled = false;
  const opened = new Promise<Started>((done, failed) => {
    resolve = (value) => {
      settled = true;
      done(value);
    };
    reject = (error) => {
      settled = true;
      failed(error);
    };
  });
  const socket: LiveSocket = factory.open({
    open() {
      if (start === undefined) resolve({});
      else
        queueMicrotask(() => socket.send(JSON.stringify({ type: 'session.start', session: start })));
    },
    message(data) {
      const event = settled ? undefined : (JSON.parse(data) as { type?: string; session?: Started });
      if (event?.type === 'session.started') resolve(event.session ?? {});
      else deliver((events) => events.message(data));
    },
    error(failure, detail) {
      if (settled) return deliver((events) => events.error(failure, detail));
      const cause = { type: 'websocket', ...detail };
      reject(
        failure === 'rejected'
          ? new LiveConnectionRejected('Fixture session rejected', { cause })
          : new Error('Fixture session failed', { cause }),
      );
      socket.close();
    },
    closed(code) {
      if (settled) return deliver((events) => events.closed(code));
      reject(new Error('Fixture session closed'));
    },
  });
  signal?.addEventListener(
    'abort',
    () => {
      if (settled) return;
      socket.send(JSON.stringify({ type: 'session.close' }));
      socket.close();
      reject(new Error('Fixture session canceled'));
    },
    { once: true },
  );
  return {
    socket,
    opened,
    listen(events: LiveSocketEvents) {
      target = events;
      for (const work of held.splice(0)) work(events);
    },
  };
}
