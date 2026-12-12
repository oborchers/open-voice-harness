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
    async create(session, offer) {
      validateOffer(offer);
      const response = await ports.http({
        url: endpoint,
        authorization,
        body: { session, transport: { type: 'webrtc', sdp: offer } },
        timeoutMs: 10000,
      });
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
        answer,
        attach: (events) => attach(factory, events, ports.scheduler),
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
    throw new Error('Invalid WebRTC audio offer');
}

/** Close-only retries never create another billable session. Finalization may remain unconfirmed. */
async function closeUnattached(factory: LiveSocketFactory, scheduler: Scheduler): Promise<void> {
  for (const delay of [250, 500]) {
    await new Promise<void>((resolve) => scheduler.after(delay, resolve));
    try {
      await closeOnce(factory, scheduler);
      return;
    } catch {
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
  const socket = await attach(
    factory,
    {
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
    },
    scheduler,
  );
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
  scheduler: Scheduler,
): Promise<LiveSocket> {
  return new Promise((resolve, reject) => {
    let opened = false;
    const cancel = scheduler.after(10000, () => {
      socket.close();
      reject(new Error('WebRTC sideband attachment timed out'));
    });
    const failed = () => {
      cancel();
      if (!opened) reject(new Error('WebRTC sideband attachment failed'));
    };
    const socket = factory.open({
      open() {
        opened = true;
        cancel();
        resolve(socket);
      },
      message: (data) => events.message(data),
      error() {
        failed();
        events.error();
      },
      closed() {
        failed();
        events.closed();
      },
    });
  });
}
