import type { PlayerConfig, Scheduler } from '@ovh/core/contracts';

/** Release a confirmed mute after local speech ends, even without fresh stats. */
export class RtcRecovery {
  private active = false;
  private cancel: (() => void) | undefined;
  constructor(
    private readonly config: () => PlayerConfig,
    private readonly scheduler: Scheduler,
    private readonly release: () => void,
  ) {}
  start(speaking: boolean): void {
    this.reset();
    this.active = true;
    this.speech(speaking);
  }
  speech(speaking: boolean): void {
    if (!this.active) return;
    this.cancel?.();
    this.cancel = speaking
      ? undefined
      : this.scheduler.after(
          Math.max(20, this.config().rtcSpeechEndReleaseMs ?? 400),
          this.release,
        );
  }
  reset(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.active = false;
  }
}
