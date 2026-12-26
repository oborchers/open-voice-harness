import { browserScheduler } from './network';
import type { RtcEnvironment } from './rtc-context';

/** The browser behind a WebRTC call. A test passes its own. */
export const rtcEnvironment: Omit<RtcEnvironment, 'meter' | 'silence'> = {
  peer: () => new RTCPeerConnection(),
  audioCodecs: () => RTCRtpReceiver.getCapabilities?.('audio')?.codecs ?? [],
  audio: () => document.createElement('audio'),
  stream: (track) => new MediaStream([track]),
  scheduler: browserScheduler,
  now: () => performance.now(),
  hidden: () => document.hidden,
};
