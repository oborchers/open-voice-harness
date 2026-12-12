import type { PlayerConfig, Scheduler } from '@ovh/core/contracts';

/** Deadlines are independent of remote sound and getStats, which may stall. */
export class RtcRecovery {
  private active = false;
  private speaking = false;
  private provider = false;
  private sustainedSpeech = false;
  private frames = 0;
  private cancel: (() => void) | undefined;
  constructor(
    private readonly config: () => PlayerConfig,
    private readonly scheduler: Scheduler,
    private readonly release: (falseStop: boolean) => void,
  ) {}
  start(speaking: boolean): void {
    this.reset();
    this.active = true;
    this.speaking = speaking;
    this.cancel = this.scheduler.after(this.config().rtcFalseStopMs ?? 1200, () => {
      if (!this.provider && !this.sustainedSpeech) this.finish();
    });
  }
  probability(value: number, threshold: number): void {
    if (!this.active) return;
    // Five further frames distinguish sustained input from the two-frame stop.
    this.frames = value >= threshold ? this.frames + 1 : 0;
    if (this.frames >= 5) this.sustainedSpeech = true;
  }
  confirm(): void {
    if (!this.active) return;
    this.provider = true;
    if (!this.speaking) this.finish();
  }
  speech(speaking: boolean): void {
    this.speaking = speaking;
    if (!this.active) return;
    if (speaking) {
      this.cancel?.();
      return;
    }
    if (this.provider) this.finish();
    else {
      this.cancel?.();
      this.cancel = this.scheduler.after(this.config().rtcSpeechEndReleaseMs ?? 400, () =>
        this.finish(),
      );
    }
  }
  private finish(): void {
    const falseStop = !this.provider && !this.sustainedSpeech;
    this.reset();
    this.release(falseStop);
  }
  reset(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.active = this.provider = this.sustainedSpeech = false;
    this.frames = 0;
  }
}
