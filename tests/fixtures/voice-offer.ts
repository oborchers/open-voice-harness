/** A synthetic browser offer. The fake providers never read it as media. */
export const syntheticOffer =
  'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';

type Generations = { clientGen?: number; providerGen?: number; playbackEpoch?: number };

/**
 * Lets a scripted voice client answer every offer request like a browser does. The client's `hello`
 * declares the `rtc` capability.
 */
export function answerOffers(socket: WebSocket): void {
  const current: Generations = {};
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') return;
    const message = JSON.parse(data) as Generations & { type: string };
    if (message.type === 'welcome' || message.type === 'connection') {
      for (const key of ['clientGen', 'providerGen', 'playbackEpoch'] as const)
        if (message[key] !== undefined) current[key] = message[key];
    }
    if (message.type === 'rtc.offer_requested')
      socket.send(
        JSON.stringify({
          type: 'webrtc_offer',
          ...current,
          providerGen: message.providerGen,
          sdp: syntheticOffer,
        }),
      );
  });
}
