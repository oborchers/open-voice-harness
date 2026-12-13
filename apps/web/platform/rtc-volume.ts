import type { PlayerConfig, Scheduler } from '@ovh/core/contracts';
import { Ducking } from '../audio/ducking';
import type { RtcMeter } from './rtc-meter';

/** Keep playback on the RTC audio element, independent of the upstream PCM meter. */
export class RtcVolume {
  private readonly ducking: Ducking;
  private cancel: (() => void) | undefined;
  private stopped = false;
  private fadeStarted = -Infinity;
  private gain: AudioParam | undefined;
  private level = 1;
  private readonly elementVolume: boolean;
  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly clock: { scheduler: Scheduler; now(): number; hidden?(): boolean },
    config: PlayerConfig['ducking'],
  ) {
    this.ducking = new Ducking(config);
    audio.volume = 0.5;
    this.elementVolume = audio.volume === 0.5;
    audio.volume = 1;
  }
  attach(meter: RtcMeter): void {
    if (this.elementVolume) return;
    this.gain = meter.playback?.();
    if (this.gain) {
      this.audio.muted = true;
      this.gain.value = this.level;
    }
  }
  private apply(level: number): void {
    this.level = level;
    if (this.gain) this.gain.value = level;
    else this.audio.volume = level;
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
    const from = this.gain?.value ?? this.audio.volume;
    const started = this.clock.now();
    const step = () => {
      const elapsed = this.clock.now() - started;
      if (this.clock.hidden?.() || elapsed >= 15) {
        this.apply(0);
        this.audio.muted = true;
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
    this.audio.muted = !!this.gain;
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
