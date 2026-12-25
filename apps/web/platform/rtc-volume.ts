import type { PlayerConfig, Scheduler } from '@ovh/core/contracts';
import { Ducking } from '../audio/ducking';
import type { Intervention } from './media-log';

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
  private ducked = false;
  private reported: Intervention['action'] = 'released';
  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly clock: { scheduler: Scheduler; now(): number; hidden?(): boolean },
    config: PlayerConfig['ducking'],
    private readonly changed?: (action: Intervention['action'], reason: string) => void,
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
    this.note(cut ? 'provider_interrupted' : 'next_answer');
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
    this.note(off ? 'sound_off' : 'sound_on');
  }
  /** Reports what the element plays now. Fades are part of the release that starts them. */
  private note(reason: string): void {
    const muted = this.silenced || this.stopped || this.cut;
    const action = muted ? 'muted' : this.ducked ? 'lowered' : ('released' as const);
    if (action === this.reported) return;
    this.reported = action;
    this.changed?.(action, reason);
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
      const gain = this.ducking.gain(now);
      this.apply(Math.min(gain, (now - this.fadeStarted) / 40));
      this.ducked = gain < 1;
      this.note(this.ducked ? 'speech_suspected' : 'suspicion_over');
      if (this.level !== 1) this.schedule();
    });
  }
  /** Background stops mute synchronously. Foreground fades use elapsed time, not timer counts. */
  stop(reason = 'manual'): void {
    this.cancel?.();
    this.stopped = true;
    this.note(reason);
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

  resume(reason = 'quiet'): void {
    this.close();
    this.stopped = false;
    this.ducked = false;
    this.note(reason);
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
