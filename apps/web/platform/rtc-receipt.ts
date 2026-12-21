import type { RtcMeter } from './rtc-meter';
import type { PlaybackProgress } from '@ovh/core/contracts';
import { browserScheduler } from './network';
import type { Scheduler } from '@ovh/core/contracts';
import type { RtcContext } from './rtc-context';

export interface RtcEnvironment {
  peer(): RTCPeerConnection;
  audioCodecs?(): RTCRtpCodec[];
  audio(): HTMLAudioElement;
  meter(stream: MediaStream): RtcMeter;
  stream(track: MediaStreamTrack): MediaStream;
  scheduler: Scheduler;
  now(): number;
  hidden?(): boolean;
}
export const rtcEnvironment: Omit<RtcEnvironment, 'meter'> = {
  peer: () => new RTCPeerConnection(),
  audioCodecs: () => RTCRtpReceiver.getCapabilities?.('audio')?.codecs ?? [],
  audio: () => document.createElement('audio'),
  stream: (track) => new MediaStream([track]),
  scheduler: browserScheduler,
  now: () => performance.now(),
  hidden: () => document.hidden,
};

/** Direct RTC media with receiver counters and no answer-specific source position. */

export function receipt(c: RtcContext, progress = c.position()): void {
  c.send({ type: 'receipt', progress });
}
export function output(c: RtcContext, playing: boolean, time = c.environment.now()): void {
  if (c.playing === playing) return;
  c.playing = playing;
  if (!playing) c.resetSpeech();
  c.send({ type: 'media_output', ...c.generations(), playing, time });
  diagnostic(c, true, time);
  if (!playing) receipt(c);
}
export function withCounts(
  c: RtcContext,
  progress: PlaybackProgress,
  counts = c.counts,
): PlaybackProgress {
  return {
    ...progress,
    received: counts?.received ?? 0,
    rendered: counts?.rendered ?? 0,
    discarded: counts?.discarded ?? 0,
    concealed: counts?.concealed ?? 0,
    evidence: {
      ...progress.evidence!,
      ...(counts?.observed ? { rtcSamples: true } : {}),
    },
  };
}
export function positionBase(c: RtcContext): PlaybackProgress {
  return {
    ...c.generations(),
    segment: c.segment,
    received: 0,
    rendered: 0,
    discarded: 0,
    missing: 0,
    concealed: 0,
    state: 'running',
    status: 'uncertain',
    evidence: {
      attribution: 'unknown',
      endConfirmed: false,
      deviceKnown: false,
      uninterrupted: false,
    },
  };
}
export function finalReceipt(c: RtcContext): void {
  void c.freshPosition().then((progress) => {
    if (progress.evidence?.rtcSamples) receipt(c, progress);
  });
}
export function diagnostic(c: RtcContext, force: boolean, time: number): void {
  if (!c.diagnosticState || (!force && time - c.diagnosticAt < 1000)) return;
  c.diagnosticAt = time;
  c.events.state({ ...c.diagnosticState, time });
}
