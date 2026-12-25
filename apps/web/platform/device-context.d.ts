import type { AudioWelcome } from '@ovh/core/contracts';
import type { BargeInDetector } from '../audio/detector';
import type { WorkletControl } from '../audio/bridge';
import type { DeviceEvents, DeviceState } from '../client/ports';
import { RtcMedia } from './rtc';
import type { MediaLog } from './media-log';
import type { MicrophoneLog } from './microphone-log';
import type { DeviceEnvironment } from './device-environment';

export interface DeviceContext {
  readonly context: AudioContext;
  stream: MediaStream | undefined;
  source: MediaStreamAudioSourceNode | undefined;
  pendingStream: MediaStream | undefined;
  player: AudioWorkletNode | undefined;
  detector: BargeInDetector | undefined;
  closed: boolean;
  rtc: RtcMedia | undefined;
  ducking: AudioWelcome['player']['ducking'];
  duckingAllowed: boolean;
  outputSink: string;
  suspecting: boolean;
  duckingActive: boolean;
  duckProbability: number;
  captureGeneration: number;
  recovering: Promise<void>;
  capturing: boolean;
  muted: boolean;
  awaitingProvider: boolean;
  readonly media: MediaLog;
  readonly microphoneLog: MicrophoneLog;
  readonly events: DeviceEvents;
  state(): DeviceState;
  updateCaptureTracks(stream?: MediaStream): void;
  routeContext(): Promise<void>;
  post(control: WorkletControl): void;
  readonly environment: DeviceEnvironment;
  readonly tapForCapture: boolean;
}
