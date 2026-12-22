import type { PlayerConfig, SpeechStopEvidence } from '@ovh/core/contracts';

/**
 * Decide whether an active playback stops for the caller. A provider transcript has to
 * confirm local speech, because the local detector also fires on ambient noise. Noise
 * without words only ducks.
 */
export class SpeechConfirmation {
  private until = -Infinity;

  constructor(
    private readonly mode: PlayerConfig['stopConfirmation'] = 'transcript',
    private readonly lateMs = 1200,
  ) {}

  /** Report a local speech edge. Returns evidence when the edge alone stops playback. */
  speech(speaking: boolean, playing: boolean, now: number): SpeechStopEvidence | undefined {
    if (!speaking) {
      if (this.until === Infinity) this.until = now + this.lateMs;
      return;
    }
    this.until = playing ? Infinity : -Infinity;
    if (playing && this.mode === 'none') {
      this.reset();
      return 'local';
    }
  }

  transcript(now: number): boolean {
    const confirmed = now <= this.until;
    this.reset();
    return confirmed;
  }

  reset(): void {
    this.until = -Infinity;
  }
}
