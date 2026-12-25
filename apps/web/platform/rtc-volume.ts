import type { PlayerConfig, Scheduler } from '@ovh/core/contracts';
import { Ducking } from '../audio/ducking';

/** Keep playback on the RTC audio element, independent of the upstream PCM meter. */
export class RtcVolume {
  private readonly ducking: Ducking;
  private cancel: (() => void) | undefined;
  private stopped = false;
  private fadeStarted = -Infinity;
  private level = 1;
  private silenced = false;
  private halted = false;
  private cut = false;
  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly clock: { scheduler: Scheduler; now(): number; hidden?(): boolean },
    config: PlayerConfig['ducking'],
  ) {
    this.ducking = new Ducking(config);
  }
  private apply(level: number): void {
    this.level = level;
    this.audio.volume = this.silenced ? 0 : level;
    this.audio.muted = this.silenced || this.halted || this.cut;
  }
  /** The provider dropped the current answer. Its remaining sound stays unheard. */
  interrupted(cut: boolean): void {
    this.cut = cut;
    this.apply(this.level);
  }
  /**
   * Keep the remote stream on the audio element so browser echo cancellation retains its
   * playback reference. iOS Safari reports a new volume and then silently reverts it, so
   * silence must mute the element. Fades and partial ducking are unavailable there.
   * The upstream meter remains independent of mute.
   */
  silence(off: boolean): void {
    this.silenced = off;
    this.apply(this.level);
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
      this.apply(Math.min(this.ducking.gain(now), (now - this.fadeStarted) / 40));
      if (this.level !== 1) this.schedule();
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
        this.halted = true;
        this.apply(0);
        this.cancel = undefined;
        return;
      }
      // Apply the first attenuation synchronously, even if the next timer is delayed.
      this.apply(from * (1 - Math.max(1 / 3, elapsed / 15)));
      this.cancel = this.clock.scheduler.after(5, step);
    };
    step();
  }

  resume(): void {
    this.close();
    this.stopped = false;
    const now = this.clock.now();
    this.halted = false;
    if (this.clock.hidden?.()) {
      this.apply(this.ducking.gain(now));
      return;
    }
    this.fadeStarted = now;
    this.apply(0);
    this.schedule();
  }
  close(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.ducking.reset();
    this.fadeStarted = -Infinity;
  }
}
