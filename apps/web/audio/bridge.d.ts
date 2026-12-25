/** In-process messages between the browser controller and its AudioWorklet. */
import type { AudioPacket, AudioWelcome, PlaybackProgress } from '@ovh/core/contracts';
import type { SpeechEvent } from './detector';
import type { LocalStop, PlayerMetrics } from './player';

export type WorkletControl =
  | { type: 'configure'; welcome: AudioWelcome }
  | { type: 'packet'; packet: AudioPacket; time: number }
  | { type: 'speech'; event: SpeechEvent }
  | { type: 'confirm-speech'; time: number }
  | { type: 'duck-policy'; allowed: boolean }
  | { type: 'duck'; speaking: boolean; time: number }
  | { type: 'stop'; requestedFrame: number }
  | { type: 'power'; state: string }
  | { type: 'sound'; off: boolean }
  | { type: 'learn-echo' }
  | { type: 'prefix' }
  | { type: 'position' };
export type WorkletEvent =
  | {
      type: 'hearing-output';
      pcm: Uint8Array;
      frame: number;
      rate: number;
      progress: PlaybackProgress | undefined;
    }
  | { type: 'wake'; frame: number; rate: number; prefixSamples?: number; toRenderMs?: number }
  | { type: 'mic'; samples: Int16Array; segment: number; position: number }
  | { type: 'vad'; frame: Float32Array }
  /** Ducking started or stopped lowering the output, including hold and release ramp. */
  | { type: 'ducked'; ducked: boolean }
  | {
      type: 'progress';
      rate: number;
      progress: PlaybackProgress;
      metrics: PlayerMetrics;
      frame: number;
      quantum: number;
      queue: number;
      renderDelayMs: number;
      targetMs: number;
      playing: boolean;
    }
  | { type: 'stop'; stop: LocalStop }
  | { type: 'prefix'; samples: Float32Array }
  | { type: 'position'; progress: PlaybackProgress };
