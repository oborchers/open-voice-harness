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
/** Streaming hysteresis at the official 512-sample, 16 kHz model cadence. */
export class SileroDetector implements BargeInDetector {
  private readonly attackFrames: number;
  private readonly releaseFrames: number;
  private readonly startThreshold: number;
  private readonly endThreshold: number;
  private attack = 0;
  private release = 0;
  private speaking = false;
  private readonly queue: Float32Array[] = [];
  private pending: Promise<void> | undefined;
  private closed = false;
  private mode: DetectorMode = 'barge-in';
  constructor(
    private readonly model: ProbabilityModel,
    config: DetectorConfig,
    private readonly events: {
      speech: (event: SpeechEvent) => void;
      probability?: (value: number) => void;
      error: () => void;
      now: () => number;
    },
  ) {
    this.startThreshold = config.startThreshold ?? 0.65;
    this.endThreshold = config.endThreshold ?? 0.35;
    this.attackFrames = Math.max(1, Math.ceil((config.minSpeechMs ?? 20) / 32));
    this.releaseFrames = Math.max(1, Math.ceil((config.redemptionMs ?? 800) / 32));
    model.reset();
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
        const probability = await this.model.probability(frame);
        if (!this.closed) {
          this.events.probability?.(probability);
          this.observe(probability);
        }
      }
    } catch {
      if (!this.closed) this.events.error();
    } finally {
      this.pending = undefined;
    }
  }
  private observe(probability: number): void {
    if (!this.speaking) {
      this.attack = probability >= this.startThreshold ? this.attack + 1 : 0;
      if (this.attack < this.attackFrames) return;
      this.speaking = true;
      this.attack = 0;
    } else {
      this.release = probability < this.endThreshold ? this.release + 1 : 0;
      if (this.release < this.releaseFrames) return;
      this.speaking = false;
      this.release = 0;
    }
    this.events.speech({
      speaking: this.speaking,
      probability,
      time: this.events.now(),
      mode: this.mode,
    });
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.queue.length = 0;
    await this.pending;
    await this.model.close();
  }
}
