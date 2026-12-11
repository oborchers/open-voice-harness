import type { PlayerConfig, Scheduler } from '@ovh/core/contracts';
import { Ducking } from '../audio/ducking';

/** Keep playback on the RTC audio element, independent of the upstream PCM meter. */
export class RtcVolume {
  private readonly ducking: Ducking;
  private cancel: (() => void) | undefined;
  private stopped = false;
  private fadeStarted = -Infinity;
  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly clock: { scheduler: Scheduler; now(): number; hidden?(): boolean },
    config: PlayerConfig['ducking'],
  ) {
    this.ducking = new Ducking(config);
    audio.volume = 1;
  }
  allowDucking(allowed: boolean): void {
    this.ducking.allow(allowed);
    if (!this.stopped) this.schedule();
  }
  suspect(speaking: boolean): void {
    this.ducking.speech(speaking, this.clock.now());
    if (!this.stopped) this.schedule();
  }
  erle(db: number | undefined): void {
    this.ducking.erle(db);
  }
  private schedule(): void {
    this.cancel?.();
    this.cancel = this.clock.scheduler.after(10, () => {
      const now = this.clock.now();
      this.audio.volume = Math.min(this.ducking.gain(now), (now - this.fadeStarted) / 40);
      if (this.audio.volume !== 1) this.schedule();
    });
  }
  /** Background stops mute synchronously. Foreground fades use elapsed time, not timer counts. */
  stop(): void {
    this.cancel?.();
    this.stopped = true;
    const from = this.audio.volume;
    const started = this.clock.now();
    const step = () => {
      const elapsed = this.clock.now() - started;
      if (this.clock.hidden?.() || elapsed >= 15) {
        this.audio.volume = 0;
        this.audio.muted = true;
        this.cancel = undefined;
        return;
      }
      // Apply the first attenuation synchronously, even if the next timer is delayed.
      this.audio.volume = from * (1 - Math.max(1 / 3, elapsed / 15));
      this.cancel = this.clock.scheduler.after(5, step);
    };
    step();
  }

  resume(): void {
    this.close();
    this.stopped = false;
    const now = this.clock.now();
    this.audio.muted = false;
    if (this.clock.hidden?.()) {
      this.audio.volume = this.ducking.gain(now);
      return;
    }
    this.fadeStarted = now;
    this.audio.volume = 0;
    this.schedule();
  }
  close(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.ducking.reset();
    this.fadeStarted = -Infinity;
  }
}
