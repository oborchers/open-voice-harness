import { LiveConnectionRejected } from '@ovh/core/contracts';
import { gptProviderEvents } from './provider-events';
import type {
  LiveAdapterPorts,
  LiveAuthorization,
  LiveSocket,
  LiveSocketEvents,
  LiveSocketFactory,
  Scheduler,
  WebRtcProvider,
} from '@ovh/core/contracts';
import { gptSocketOptions } from './gpt-transport';

interface Created {
  session?: { id?: unknown; expires_at?: number };
  transport?: { type?: string; sdp?: unknown };
}
/** GPT-Live signaling and sideband finalization stay with its protocol. */
export function gptWebRtcProvider(
  ports: Pick<LiveAdapterPorts, 'http' | 'socket' | 'scheduler'>,
  authorization: LiveAuthorization,
  endpoint = gptSocketOptions.url.replace(/^ws/, 'http'),
): WebRtcProvider {
  return {
    async create(session, offer, signal) {
      validateOffer(offer);
      const response = await ports.http({
        url: endpoint,
        authorization,
        body: { session, transport: { type: 'webrtc', sdp: offer } },
        ...(signal ? { signal } : {}),
      });
      if ([400, 401, 403, 404, 422].includes(response.status))
        throw new LiveConnectionRejected('WebRTC session creation rejected');
      if (response.status !== 201) throw new Error('WebRTC session creation failed');
      const created = (await response.json()) as Created;
      const id = created.session?.id;
      const answer = created.transport?.sdp;
      if (
        typeof id !== 'string' ||
        !id ||
        created.transport?.type !== 'webrtc' ||
        typeof answer !== 'string' ||
        !answer ||
        answer.length > 48000
      )
        throw new Error('Invalid WebRTC session response');
      const url = `${endpoint.replace(/^http/, 'ws')}/${encodeURIComponent(id)}/attach`;
      const factory = ports.socket({ ...gptSocketOptions, url, authorization });
      return {
        id,
        answer,
        attach: (events, signal) => attach(factory, events, signal),
        close: () => closeUnattached(factory, ports.scheduler),
        ...(created.session?.expires_at !== undefined
          ? { expiresAt: created.session.expires_at }
          : {}),
      };
    },
  };
}

function validateOffer(sdp: string): void {
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter((line) => line.startsWith('m='));
  if (
    sdp.length > 48000 ||
    !sdp.startsWith('v=0\r\n') ||
    media.length !== 2 ||
    !media[0]?.match(/^m=audio \d+ UDP\/TLS\/RTP\/SAVPF \d+( \d+)*$/) ||
    !media[1]?.match(/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/)
  )
    throw new LiveConnectionRejected('Invalid WebRTC audio offer');
}

/** Close-only retries never create another billable session. Finalization may remain unconfirmed. */
async function closeUnattached(factory: LiveSocketFactory, scheduler: Scheduler): Promise<void> {
  for (const delay of [250, 500]) {
    await new Promise<void>((resolve) => scheduler.after(delay, resolve));
    try {
      await closeOnce(factory, scheduler);
      return;
    } catch (error) {
      if (error instanceof LiveConnectionRejected) throw error;
      /* Retry only the existing session, then report unconfirmed finalization. */
    }
  }
  throw new Error('WebRTC finalization unconfirmed');
}

async function closeOnce(factory: LiveSocketFactory, scheduler: Scheduler): Promise<void> {
  let confirmed!: () => void;
  let failed!: (error: Error) => void;
  let closing = false;
  const completion = new Promise<void>((resolve, reject) => {
    confirmed = resolve;
    failed = reject;
  });
  const disconnected = () => {
    if (closing) failed(new Error('WebRTC finalization unconfirmed'));
  };
  const socket = await attach(factory, {
    open() {},
    message(data) {
      try {
        if ((JSON.parse(data) as { type?: string }).type === gptProviderEvents.sessionClosed)
          confirmed();
      } catch {
        /* Invalid provider events do not prove finalization. */
      }
    },
    error: disconnected,
    closed: disconnected,
  });
  closing = true;
  const cancel = scheduler.after(2000, () => failed(new Error('WebRTC finalization unconfirmed')));
  try {
    if (!socket.send(JSON.stringify({ type: gptProviderEvents.closeSession })))
      throw new Error('WebRTC close rejected');
    await completion;
  } finally {
    cancel();
    socket.close();
  }
}

function attach(
  factory: LiveSocketFactory,
  events: LiveSocketEvents,
  signal?: AbortSignal,
): Promise<LiveSocket> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let opened = false;
    let rejected = false;
    const aborted = () => failed(new Error('WebRTC attachment canceled'));
    const cleanup = () => signal?.removeEventListener('abort', aborted);
    const failed = (error: Error) => {
      cleanup();
      if (opened || rejected) return;
      rejected = true;
      reject(error);
      socket.close();
    };
    const socket = factory.open({
      open() {
        if (rejected) return;
        opened = true;
        cleanup();
        resolve(socket);
      },
      message: (data) => events.message(data),
      error(failure) {
        failed(
          failure === 'rejected'
            ? new LiveConnectionRejected('WebRTC sideband attachment rejected')
            : new Error('WebRTC sideband attachment failed'),
        );
        events.error(failure);
      },
      closed() {
        failed(new Error('WebRTC sideband attachment closed'));
        events.closed();
      },
    });
    signal?.addEventListener('abort', aborted, { once: true });
  });
}
