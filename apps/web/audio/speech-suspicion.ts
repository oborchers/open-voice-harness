/** Independent, permissive hysteresis over Silero scores, at 32 ms per frame. */
export class SpeechSuspicion {
  private speaking = false;
  private quiet = 0;
  constructor(private readonly emit: (speaking: boolean) => void) {}
  observe(probability: number): void {
    if (!this.speaking && probability >= 0.35) {
      this.speaking = true;
      this.quiet = 0;
      this.emit(true);
    } else if (this.speaking) {
      this.quiet = probability < 0.2 ? this.quiet + 1 : 0;
      if (this.quiet >= 3) {
        this.speaking = false;
        this.emit(false);
      }
    }
  }
}
