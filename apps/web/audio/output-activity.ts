import type { PlayerConfig } from '@ovh/core/contracts';

/** Device-clock observation, independent of provider packet cadence and queue depth. */
export class OutputActivity {
  readonly threshold: number;
  private readonly quietLimit: number;
  private quiet = 0;
  playing = false;
  constructor(rate: number, config: PlayerConfig) {
    this.threshold = config.outputSilenceRms ?? 0.001;
    this.quietLimit = (rate * (config.outputSilenceMs ?? 600)) / 1000;
  }
  reset(): void {
    this.quiet = 0;
    this.playing = false;
  }
  render(samples: Float32Array): void {
    const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    if (rms > this.threshold) {
      this.quiet = 0;
      this.playing = true;
    } else {
      this.quiet += samples.length;
      if (this.quiet >= this.quietLimit) this.playing = false;
    }
  }
}
