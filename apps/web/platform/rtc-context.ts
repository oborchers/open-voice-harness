import { RtcVolume } from './rtc-volume';
import { RtcMetrics } from './rtc-metrics';
import { RtcOutput } from './rtc-output';
import type { RtcMeter } from './rtc-meter';
import type { AudioControl, PlaybackProgress } from '@ovh/core/contracts';
import type { DeviceEvents, DeviceState } from '../client/ports';
import { browserScheduler } from './network';
import type { Scheduler } from '@ovh/core/contracts';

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

export interface RtcContext {
  metrics: RtcMetrics | undefined;
  counts: RtcOutput | undefined;
  segment: number;
  volume: RtcVolume | undefined;
  peer: RTCPeerConnection | undefined;
  audio: HTMLAudioElement | undefined;
  meter: RtcMeter | undefined;
  lastSound: number;
  playing: boolean;
  stopped: boolean;
  speaking: boolean;
  quietSince: number | undefined;
  resumeArmed: boolean;
  mutedSoundSince: number | undefined;
  silenceRms: number;
  silenceMs: number;
  diagnosticState: DeviceState | undefined;
  diagnosticAt: number;
  pairObserved: boolean;
  readonly events: DeviceEvents;
  readonly environment: RtcEnvironment;
  send(control: AudioControl): void;
  generations(): { clientGen: number; providerGen: number; playbackEpoch: number };
  schedule(peer: RTCPeerConnection): void;
  release(): void;
  position(): PlaybackProgress;
  resetSpeech(): void;
  freshPosition(): Promise<PlaybackProgress>;
}
