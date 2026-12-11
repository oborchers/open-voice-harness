import type {
  LiveConnect,
  LiveSocket,
  LiveSocketEvents,
  WebRtcProvider,
} from '@ovh/core/contracts';
import type { CredentialSource } from './provider';
import { liveSessionEndpoint, providerSockets, scheduler, providerKey } from './provider';

interface Created {
  session?: { id?: unknown; expires_at?: number };
  transport?: { type?: string; sdp?: unknown };
}
/** The API key and full session configuration remain on the trusted server. */
export function providerWebRtc(
  apiKeyEnv: CredentialSource,
  session: (input: LiveConnect) => object,
  endpoint = liveSessionEndpoint.replace(/^ws/, 'http'),
): WebRtcProvider {
  return {
    async create(input, offer) {
      validateOffer(offer);
      const key = await providerKey(apiKeyEnv);
      if (!key) throw new Error('Configured Live API key environment variable is missing');
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: session(input),
          transport: { type: 'webrtc', sdp: offer },
        }),
        signal: AbortSignal.timeout(10000),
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
      const url = new URL(`${endpoint}/${encodeURIComponent(id)}/attach`);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const factory = providerSockets(apiKeyEnv, url.href);
      return {
        answer,
        attach: (events) => attach(factory, events),
        close: () => closeUnattached(factory),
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
async function closeUnattached(factory: {
  open(events: LiveSocketEvents): LiveSocket;
}): Promise<void> {
  for (const delay of [250, 500]) {
    await new Promise<void>((resolve) => scheduler.after(delay, resolve));
    try {
      await closeOnce(factory);
      return;
    } catch {
      /* Retry only the existing session, then report unconfirmed finalization. */
    }
  }
  throw new Error('WebRTC finalization unconfirmed');
}

async function closeOnce(factory: { open(events: LiveSocketEvents): LiveSocket }): Promise<void> {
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
        if ((JSON.parse(data) as { type?: string }).type === 'session.closed') confirmed();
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
    if (!socket.send(JSON.stringify({ type: 'session.close' })))
      throw new Error('WebRTC close rejected');
    await completion;
  } finally {
    cancel();
    socket.close();
  }
}

function attach(
  factory: { open(events: LiveSocketEvents): LiveSocket },
  events: LiveSocketEvents,
): Promise<LiveSocket> {
  return new Promise((resolve, reject) => {
    let opened = false;
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('WebRTC sideband attachment timed out'));
    }, 10000);
    const failed = () => {
      clearTimeout(timer);
      if (!opened) reject(new Error('WebRTC sideband attachment failed'));
    };
    const socket = factory.open({
      open() {
        opened = true;
        clearTimeout(timer);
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
