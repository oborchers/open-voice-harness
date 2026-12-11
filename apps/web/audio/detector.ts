import { FrameProcessor, Message } from '@ricky0123/vad-web';
import type { DetectorConfig } from '@ovh/core/contracts';

export type DetectorMode = 'barge-in' | 'wake';
export interface SpeechEvent {
  speaking: boolean;
  probability: number;
  time: number;
  mode: DetectorMode;
}
export interface ProbabilityModel {
  probability(frame: Float32Array): Promise<number>;
  reset(): void;
  close(): Promise<void>;
}
export interface BargeInDetector {
  process(frame: Float32Array): boolean;
  setMode(mode: DetectorMode): void;
  close(): Promise<void>;
}
/** Pinned vad-web duration rules, using our band-limited 16 kHz capture frames. */
export class SileroDetector implements BargeInDetector {
  private readonly processor: FrameProcessor;
  private readonly queue: Float32Array[] = [];
  private pending: Promise<void> | undefined;
  private closed = false;
  private probability = 0;
  private mode: DetectorMode = 'barge-in';
  constructor(
    private readonly model: ProbabilityModel,
    config: DetectorConfig,
    private readonly events: {
      speech: (event: SpeechEvent) => void;
      error: () => void;
      now: () => number;
    },
  ) {
    this.processor = new FrameProcessor(
      async (frame) => {
        const isSpeech = await model.probability(frame);
        return { isSpeech, notSpeech: 1 - isSpeech };
      },
      () => model.reset(),
      {
        positiveSpeechThreshold: config.startThreshold ?? 0.65,
        negativeSpeechThreshold: config.endThreshold ?? 0.35,
        minSpeechMs: config.minSpeechMs ?? 64,
        redemptionMs: config.redemptionMs ?? 300,
        preSpeechPadMs: 0,
        submitUserSpeechOnPause: false,
      },
      32,
    );
    this.processor.resume();
  }
  setMode(mode: DetectorMode): void {
    this.mode = mode;
  }
  process(frame: Float32Array): boolean {
    if (this.closed) return false;
    if (frame.length !== 512 || this.queue.length >= 8) {
      this.events.error();
      return false;
    }
    this.queue.push(frame);
    this.pending ??= this.drain();
    return true;
  }
  private async drain(): Promise<void> {
    try {
      while (this.queue.length && !this.closed) {
        const frame = this.queue.shift()!;
        await this.processor.process(frame, (event) => {
          if (this.closed) return;
          if (event.msg === Message.FrameProcessed) this.probability = event.probs.isSpeech;
          if (
            event.msg === Message.SpeechRealStart ||
            event.msg === Message.SpeechEnd ||
            event.msg === Message.VADMisfire
          )
            this.events.speech({
              speaking: event.msg === Message.SpeechRealStart,
              probability: this.probability,
              time: this.events.now(),
              mode: this.mode,
            });
        });
      }
    } catch {
      if (!this.closed) this.events.error();
    } finally {
      this.pending = undefined;
    }
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    await this.pending;
    await this.model.close();
  }
}
