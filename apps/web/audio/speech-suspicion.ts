import type { DetectorConfig } from '@ovh/core/contracts';

/** Independent duration gate over Silero scores, at 32 ms per frame. */
export class SpeechSuspicion {
  private speaking = false;
  private quiet = 0;
  private attack = 0;
  private readonly threshold: number;
  private readonly frames: number;
  constructor(
    private readonly emit: (speaking: boolean, probability: number) => void,
    config: DetectorConfig = { implementation: 'silero' },
  ) {
    this.threshold = config.suspectThreshold ?? 0.5;
    this.frames = Math.max(2, Math.ceil((config.suspectMs ?? 64) / 32));
  }
  observe(probability: number): void {
    if (!this.speaking) {
      this.attack = probability >= this.threshold ? this.attack + 1 : 0;
      if (this.attack < this.frames) return;
      this.speaking = true;
      this.quiet = this.attack = 0;
      this.emit(true, probability);
    } else {
      this.quiet = probability < 0.2 ? this.quiet + 1 : 0;
      if (this.quiet >= 3) {
        this.speaking = false;
        this.emit(false, probability);
      }
    }
  }
}
