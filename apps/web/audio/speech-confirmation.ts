import type { PlayerConfig, SpeechStopEvidence } from '@ovh/core/contracts';

export const mobileEchoWarmupMs = 10000;

/** Match one provider transcript or sustained local speech to an active playback. */
export class SpeechConfirmation {
  private until = -Infinity;
  private localAt = Infinity;
  readonly delay: number;

  constructor(
    mode: PlayerConfig['stopConfirmation'] = 'transcript',
    private readonly lateMs = 1200,
    private readonly warmupUntil = 0,
  ) {
    this.delay = mode === 'none' ? 0 : 2500;
  }

  speech(speaking: boolean, playing: boolean, now: number): void {
    if (speaking) {
      this.until = playing ? Infinity : -Infinity;
      this.localAt =
        playing && (this.delay === 0 || now >= this.warmupUntil) ? now + this.delay : Infinity;
    } else {
      this.localAt = Infinity;
      if (this.until === Infinity) this.until = now + this.lateMs;
    }
  }

  transcript(now: number): boolean {
    const confirmed = now <= this.until;
    this.reset();
    return confirmed;
  }

  local(now: number): SpeechStopEvidence | undefined {
    if (now < this.localAt) return;
    this.reset();
    return this.delay === 0 ? 'local' : 'sustained';
  }

  reset(): void {
    this.until = -Infinity;
    this.localAt = Infinity;
  }
}
