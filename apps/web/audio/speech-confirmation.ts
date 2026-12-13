/** Match one provider transcript to a local speech onset during playback. */
export class SpeechConfirmation {
  private until = -Infinity;

  constructor(private readonly lateMs = 1200) {}

  speech(speaking: boolean, playing: boolean, now: number): void {
    if (speaking) this.until = playing ? Infinity : -Infinity;
    else if (this.until === Infinity) this.until = now + this.lateMs;
  }

  take(now: number): boolean {
    const confirmed = now <= this.until;
    this.reset();
    return confirmed;
  }

  reset(): void {
    this.until = -Infinity;
  }
}
