import type {
  GptForkWebRtcRequest,
  GptWebRtcSessionResponse,
} from './generated/provider-contracts';
import { LiveConnectionRejected, liveHttpRejected } from '@ovh/core/contracts';
import { gptProviderEvents } from './provider-events';
import type {
  LiveAdapterPorts,
  LiveAuthorization,
  LiveSocket,
  LiveSocketEvents,
  LiveSocketFactory,
  Scheduler,
  WebRtcProvider,
  WebRtcSession,
} from '@ovh/core/contracts';
import { gptSocketOptions, gptStoredCloseGraceMs } from './gpt-transport';
import { forkUrl } from './gpt-recording';
import { object } from './protocol';

/** GPT-Live signaling and sideband finalization stay with its protocol. */
export function gptWebRtcProvider(
  ports: Pick<LiveAdapterPorts, 'http' | 'socket' | 'scheduler'>,
  authorization: LiveAuthorization,
  endpoint = gptSocketOptions.url.replace(/^ws/, 'http'),
): WebRtcProvider {
  return {
    create(session, offer, signal, authorized) {
      return request(
        endpoint,
        offer,
        { session, transport: { type: 'webrtc', sdp: offer } },
        signal,
        authorized,
      );
    },
    fork(source, session, offer, signal, authorized) {
      const body: GptForkWebRtcRequest = { session, transport: { type: 'webrtc', sdp: offer } };
      return request(forkUrl(endpoint, source), offer, body, signal, authorized);
    },
  };
  async function request(
    url: string,
    offer: string,
    body: object,
    signal?: AbortSignal,
    authorized?: () => void,
  ): Promise<WebRtcSession> {
    validateOffer(offer);
    const response = await ports.http({
      url,
      authorization,
      body,
      ...(signal ? { signal } : {}),
      ...(authorized ? { authorized } : {}),
    });
    if (response.status !== 201)
      throw await mediaFailure(response, object(object(body)['session'])['model']);
    const created = createdMedia((await response.json()) as GptWebRtcSessionResponse);
    const { id } = created;
    const attachUrl = `${endpoint.replace(/^http/, 'ws')}/${encodeURIComponent(id)}/attach`;
    const store = created.recordingEnabled ?? object(object(body)['session'])['store'];
    const factory = ports.socket({
      ...gptSocketOptions,
      url: attachUrl,
      authorization,
      ...(store === true ? { closeGraceMs: gptStoredCloseGraceMs } : {}),
    });
    return {
      ...created,
      attach: (events, signal) => attach(factory, events, signal),
      close: (finalized) => closeUnattached(factory, ports.scheduler, finalized),
    };
  }
}

async function mediaFailure(
  response: Awaited<ReturnType<LiveAdapterPorts['http']>>,
  model: unknown,
): Promise<Error> {
  const message = await (
    response.text?.() ?? response.json().then((value) => JSON.stringify(value))
  ).catch(() => 'No provider response text');
  const cause = { type: 'http', status: response.status, message };
  return liveHttpRejected(response.status)
    ? new LiveConnectionRejected(
        model === 'gpt-live-1.2'
          ? 'OpenAI rejected the call. If your account has no access to GPT-Live 1.2, select GPT-Live 1.1 in Live settings.'
          : 'WebRTC session creation rejected',
        { cause },
      )
    : new Error('WebRTC session creation failed', { cause });
}

function createdMedia(created: GptWebRtcSessionResponse) {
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
  const expiresAt = created.session?.expires_at;
  const store = created.session?.store;
  return {
    id,
    answer,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(typeof store === 'boolean' ? { recordingEnabled: store } : {}),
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
async function closeUnattached(
  factory: LiveSocketFactory,
  scheduler: Scheduler,
  finalized?: (data: string) => void,
): Promise<void> {
  for (const delay of [250, 500]) {
    await new Promise<void>((resolve) => scheduler.after(delay, resolve));
    try {
      await closeOnce(factory, scheduler, finalized);
      return;
    } catch (error) {
      if (error instanceof LiveConnectionRejected) throw error;
      /* Retry only the existing session, then report unconfirmed finalization. */
    }
  }
  throw new Error('WebRTC finalization unconfirmed');
}

async function closeOnce(
  factory: LiveSocketFactory,
  scheduler: Scheduler,
  finalized?: (data: string) => void,
): Promise<void> {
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
  const events: LiveSocketEvents = {
    open() {},
    message(data) {
      try {
        if ((JSON.parse(data) as { type?: string }).type === gptProviderEvents.sessionClosed) {
          finalized?.(data);
          confirmed();
        }
      } catch {
        /* Invalid provider events do not prove finalization. */
      }
    },
    error: disconnected,
    closed: disconnected,
  };
  const abort = new AbortController();
  const cancel = scheduler.after(finalized ? gptStoredCloseGraceMs : 2000, () => {
    if (closing) failed(new Error('WebRTC finalization unconfirmed'));
    else abort.abort();
  });
  let socket: LiveSocket | undefined;
  try {
    socket = await attach(factory, events, abort.signal);
    closing = true;
    if (!socket.send(JSON.stringify({ type: gptProviderEvents.closeSession })))
      throw new Error('WebRTC close rejected');
    await completion;
  } finally {
    cancel();
    socket?.close();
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
      error(failure, detail) {
        const cause = { type: 'websocket', ...detail };
        failed(
          failure === 'rejected'
            ? new LiveConnectionRejected('WebRTC sideband attachment rejected', { cause })
            : new Error('WebRTC sideband attachment failed', { cause }),
        );
        events.error(failure, detail);
      },
      closed() {
        failed(new Error('WebRTC sideband attachment closed'));
        events.closed();
      },
    });
    signal?.addEventListener('abort', aborted, { once: true });
  });
}
