import { LiveConnectionRejected } from '@ovh/core/contracts';

/** The offer of the page, as both live providers accept it: audio and one data channel. */
export function validateAudioOffer(sdp: string): void {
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
