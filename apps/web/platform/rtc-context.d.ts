import type { MediaLog } from './media-log';
import { RtcVolume } from './rtc-volume';
import { RtcMetrics } from './rtc-metrics';
import { RtcOutput } from './rtc-output';
import type { RtcForwarded } from './rtc-forwarded';
import type { RtcMeter } from './rtc-meter';
import type { RtcReception } from './rtc-reception';
import type { AudioControl, PlaybackProgress } from '@ovh/core/contracts';
import type { DeviceEvents, DeviceState } from '../client/ports';
import type { Scheduler } from '@ovh/core/contracts';

/** A sound without any signal that keeps the audio output running. It plays from its creation on. */
export interface RtcSilence {
  /** Plays it again after the phone paused it. */
  resume(): void;
  /** `playing`, or why it does not play: `paused`, `starting` or the name of the refusal. */
  state(): string;
  close(): void;
}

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

/** What the page around a connection brings along. */
export interface RtcPage {
  resumeOnTap?: boolean;
  sink?: string | undefined;
  log?: MediaLog;
  /** The state of the silent track, for the report of the first sound. */
  silentTrack?: () => string;
}

export interface RtcContext {
  metrics: RtcMetrics | undefined;
  reception: RtcReception | undefined;
  counts: RtcOutput | undefined;
  segment: number;
  volume: RtcVolume | undefined;
  peer: RTCPeerConnection | undefined;
  forwarded: RtcForwarded;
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
  release(reason: string): void;
  position(): PlaybackProgress;
  resetSpeech(): void;
  freshPosition(): Promise<PlaybackProgress>;
}
