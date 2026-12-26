import type { Scheduler } from '@ovh/core/contracts';

// Right after its first sound the echo canceller has not learned the loudspeaker yet.
const AFTER_SOUND_MS = 1500;
// Without audible sound the microphone is not held longer than this.
const NO_SOUND_MS = 4000;

export interface FirstSoundPorts {
  scheduler: Scheduler;
  sender(): RTCRtpSender | undefined;
  failed(): void;
  /** The microphone signal is held back from the sender, or given back to it. */
  changed(action: 'paused' | 'released', reason: string): void;
}

/**
 * Sends no microphone signal while the first answer of a connection starts, because a rest of its
 * own voice would cut it off. Capture goes on and the track stays on, so the phone keeps the
 * microphone. A voice that the page hears itself gets through at once.
 */
export class RtcFirstSound {
  private announced = false;
  private done = false;
  private audible = false;
  private timed = false;
  private replacing = 0;
  private restore: (() => Promise<void>) | undefined;
  private restoring = Promise.resolve();
  private cancel: (() => void) | undefined;

  constructor(
    private readonly ports: FirstSoundPorts,
    private speaking = false,
  ) {}

  /** The provider announces its sound, which is heard a moment later. */
  starts(): void {
    this.announced = true;
    // While someone still speaks, the first audible sound decides.
    if (!this.speaking) this.hold();
  }
  sound(playing: boolean): void {
    const began = playing && !this.audible;
    this.audible = playing;
    if (!began || !this.announced) return;
    // The time counts from the first sound. A pause within the answer does not start it again.
    if (this.restore) {
      if (!this.timed) this.wait(AFTER_SOUND_MS);
      this.timed = true;
    } else if (this.speaking) this.done = true;
    else this.hold();
  }
  voice(speaking: boolean): void {
    this.speaking = speaking;
    if (speaking && this.restore) void this.release('own_speech');
  }
  /** Gives the microphone back. Settles once the sender has its track again. */
  release(reason = 'first_sound_over'): Promise<void> {
    const restore = this.restore;
    this.end(reason);
    if (restore) this.restoring = restore().catch(() => this.ports.failed());
    return this.restoring;
  }
  /** A new microphone takes the sender over, so nothing is held meanwhile. */
  async whileReleased(replace: () => Promise<void>): Promise<void> {
    this.replacing++;
    try {
      await this.release('microphone_replaced');
      await replace();
    } finally {
      this.replacing--;
    }
  }
  /** The peer ends, so nothing is left to restore. */
  close(): void {
    this.end('connection_closed');
  }
  private end(reason: string): void {
    if (this.restore) {
      this.done = true;
      this.ports.changed('released', reason);
    }
    this.restore = undefined;
    this.cancel?.();
    this.cancel = undefined;
  }
  private hold(): void {
    if (this.done || this.restore || this.replacing) return;
    const sender = this.ports.sender();
    const track = sender?.track;
    if (!sender || !track) return;
    this.restore = () => sender.replaceTrack(track);
    this.ports.changed('paused', 'first_sound');
    void sender.replaceTrack(null).catch(() => this.ports.failed());
    this.timed = this.audible;
    this.wait(this.audible ? AFTER_SOUND_MS : NO_SOUND_MS);
  }
  private wait(ms: number): void {
    this.cancel?.();
    this.cancel = this.ports.scheduler.after(ms, () => void this.release());
  }
}
