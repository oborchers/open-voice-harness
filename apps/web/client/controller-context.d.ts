import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';
import type { SpeechEvent } from '../audio/detector';
import type { CallStartup } from './call-startup';
import type { FirstExchange } from './first-exchange';
import type { ClientPorts, VoiceDevice } from './ports';
import type { Reconnect } from './reconnect';
import type { WorkingTone } from './working-tone';
import type { DoneTone } from './done-tone';

/** The call state and steps the controller's message handlers share. VoiceClient owns the one copy. */
export interface ClientContext {
  readonly ports: ClientPorts;
  readonly startup: CallStartup;
  readonly working: WorkingTone;
  readonly done: DoneTone;
  phase: 'idle' | 'starting' | 'active' | 'reconnecting' | 'standby' | 'waking';
  device: VoiceDevice | undefined;
  link: Reconnect | undefined;
  resumeToken: string | undefined;
  reconnecting: boolean;
  socketReady: boolean;
  welcome: AudioWelcome | undefined;
  token: number;
  prepared: boolean;
  providerReady: boolean;
  everReady: boolean;
  configuration: number;
  rtcReady: boolean;
  localCapture: boolean;
  lastSpeech: SpeechEvent | undefined;
  exchange: FirstExchange | undefined;
  send(control: AudioControl): void;
  output(playing: boolean): void;
  generations(): { clientGen: number; providerGen: number; playbackEpoch: number };
  ready(): void;
  rtcEstablished(): boolean;
  finish(reason?: string, message?: string): Promise<void>;
}
