/** Type-only browser ports. Executable browser APIs stay in platform. */
import type {
  AudioContext,
  AudioControl,
  AudioKey,
  AudioWelcome,
  CallStartMark,
  ClientLink,
  Scheduler,
  PlaybackProgress,
  RtcEventChannel,
  ToolResultRef,
} from '@ovh/core/contracts';
import type { SpeechEvent } from '../audio/detector';

type Diagnostic = Extract<AudioControl, { type: 'diagnostic' }>;
export type DeviceState = Omit<Diagnostic, 'type' | 'clientGen' | 'providerGen' | 'playbackEpoch'>;
export type StartupDetail = Pick<CallStartMark, 'candidateKinds' | 'selectedPair'>;
/** The two ways of a call's audio, as the device finds them now. */
export interface AudioPaths {
  /** A muted caller needs no microphone, so theirs counts as running. */
  capture: 'running' | 'silent' | 'ended';
  playback: boolean;
  /** The system holds the audio, for example for a phone call. */
  held: boolean;
  /** Changes with every new media connection. */
  connection: number;
}
export interface DeviceEvents {
  browserDiagnostic?(event: Omit<import('@ovh/core/contracts').BrowserDiagnostic, 'at'>): void;
  control?(control: AudioControl): void;
  speech(event: SpeechEvent): void;
  state(event: DeviceState): void;
  error(): void;
  health?(): void;
  mediaReady?(): void;
  startup?(phase: CallStartMark['phase'], detail?: StartupDetail): void;
}
export interface VoiceDevice {
  /** A phone: capture and playback share one audio session, and only a tap starts them. */
  readonly tapForCapture?: boolean;
  prepare(): Promise<void>;
  /** Settles once the server may be spoken to: beside the microphone, or after it. */
  select?(microphone: Promise<void>): Promise<void>;
  audioPaths?(): AudioPaths;
  audioDiagnostics?(): string;
  /** One automatic attempt to run both again. Rejects when the phone refuses. */
  restartAudio?(newCapture: boolean): Promise<void>;
  /** The person's tap: everything starts within the gesture. */
  resumeAudio?(): Promise<void>;
  configure(welcome: AudioWelcome): Promise<void>;
  offer?(events?: RtcEventChannel): Promise<string | undefined>;
  command?(data?: string, toolResult?: ToolResultRef): void;
  answer?(sdp: string): Promise<void>;
  rtcConnected?(): boolean;
  rtcProviderReady?(ready: boolean): void;
  mute?(muted: boolean): void;
  setSound?(off: boolean): void;
  confirmUser?(): void;
  disconnect?(): void;
  /** The provider reported that an answer starts. */
  announced?(): void;
  /** Sends what is still unreported about the current answer, while the call can carry it. */
  reportReception?(): void;
  finalPosition?(): Promise<PlaybackProgress> | undefined;
  say?(text: string): Promise<void>;
  power?(state: string): void;
  setDialing?(active: boolean): void;
  /** 'device' is the page's own stop after an audio disturbance, not the person's. */
  stop(reason?: 'device'): void;
  /** Silence capture without releasing the tracks needed by the hangup sound. */
  pauseCapture?(): number;
  stopCapture?(): number;
  play(name: string, started?: () => void, wanted?: () => boolean): Promise<void>;
  /** One quiet working tone. Returns how to cut it off, or nothing when it stays silent. */
  workingTone?(): (() => void) | undefined;
  /** The short sound for something passed on. Returns how long it sounds, unless it stays silent. */
  doneTone?(): number | undefined;
  /** Records for diagnosis how the working tone sounded during one wait. */
  workingWaited?(wait: import('./working-tone').WaitSummary): void;
  close(): Promise<void>;
}
export interface ClientPorts {
  device(events: DeviceEvents): VoiceDevice;
  connect(events: { open(): void; data(value: string): void; closed(): void }): ClientLink;
  networkEvents?(changed: (online: boolean, stale?: boolean) => void): () => void;
  checkConnection?(): Promise<boolean>;
  status(key: string, message?: string): void;
  startFailure?(error: unknown): string;
  diagnosticEvents?(
    record: (kind: 'error' | 'unhandledrejection', message: string, id: string) => void,
  ): () => void;
  /** Keeps the resume token where a reload of this tab can find it. */
  resume?: { write(token?: string): void };
  /** `now` is wall time, which goes on while the device sleeps. */
  scheduler: Scheduler & { now?(): number };
  startupClock?(this: void): number;
  health?(): void;
  /** Resolves once the call can be heard and can hear. */
  audioRunning?(): Promise<void>;
  /** An ended call still plays its last sound. `closed` settles once its audio is released. */
  closing?(closed: Promise<unknown>): void;
  output?(playing: boolean): void;
  context?(snapshot: AudioContext | undefined): void;
  /** The server asks to press a call key. */
  key?(action: AudioKey['action']): void;
  record?(event: string, detail: string): void;
}
