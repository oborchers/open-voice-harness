import { answeringPeer, type DataPeer } from './gemini-page';

/** A synthetic browser offer. The fake providers never read it as media. */
export const syntheticOffer =
  'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';

type Generations = { clientGen?: number; providerGen?: number; playbackEpoch?: number };
type Message = Generations & {
  type: string;
  reason?: string;
  sdp?: string;
  data?: string;
  channel?: { connection: number };
};

/**
 * Lets a scripted voice client answer every offer request like a browser does. The client's `hello`
 * declares the `rtc` capability. A forwarded data channel is carried as the page carries it.
 */
export function answerOffers(socket: WebSocket): void {
  const current: Generations = {};
  let connection: number | undefined;
  let peer: DataPeer | undefined;
  const send = (value: object) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
  };
  const attach = (answering: DataPeer) => {
    peer = answering;
    const carried = connection!;
    peer.attach({
      emit: (event) =>
        send({ type: 'provider_event', ...current, connection: carried, data: JSON.stringify(event) }),
    });
  };
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') return;
    const message = JSON.parse(data) as Message;
    if (message.type === 'welcome' || message.type === 'connection') {
      for (const key of ['clientGen', 'providerGen', 'playbackEpoch'] as const)
        if (message[key] !== undefined) current[key] = message[key];
    }
    if (message.type === 'rtc.offer_requested') {
      connection = message.channel?.connection;
      peer = undefined;
      send({
        type: 'webrtc_offer',
        ...current,
        providerGen: message.providerGen,
        sdp: syntheticOffer,
      });
    }
    const answering = message.reason === 'webrtc_answer' && answeringPeer(message.sdp ?? '');
    if (answering && connection !== undefined) attach(answering);
    if (message.type === 'rtc.command' && message.data !== undefined) peer?.command(message.data);
    // The page plays the ready tone, and only then does the provider speak.
    if (message.type === 'ready' && peer)
      send({
        type: 'call_start',
        ...current,
        mark: { phase: 'ready_tone_ended', atMs: 0, sinceClickMs: 0 },
      });
  });
}
