import type { Scheduler } from '@ovh/core/contracts';

// Right after its first sound the echo canceller has not learned the loudspeaker yet.
const AFTER_SOUND_MS = 1500;
// Without audible sound the microphone is not held longer than this.
const NO_SOUND_MS = 4000;

export interface FirstSoundPorts {
  scheduler: Scheduler;
  sender(): RTCRtpSender | undefined;
  failed(): void;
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
  private speaking = false;
  private restore: (() => Promise<void>) | undefined;
  private cancel: (() => void) | undefined;

  constructor(private readonly ports: FirstSoundPorts) {}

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
    if (this.restore) this.wait(AFTER_SOUND_MS);
    else if (this.speaking) this.done = true;
    else this.hold();
  }
  voice(speaking: boolean): void {
    this.speaking = speaking;
    if (speaking && this.restore) void this.release();
  }
  /** Gives the microphone back. */
  release(): Promise<void> {
    const restore = this.restore;
    this.close();
    return restore ? restore().catch(() => this.ports.failed()) : Promise.resolve();
  }
  /** The peer ends, so nothing is left to restore. */
  close(): void {
    if (this.restore) this.done = true;
    this.restore = undefined;
    this.cancel?.();
    this.cancel = undefined;
  }
  private hold(): void {
    if (this.done || this.restore) return;
    const sender = this.ports.sender();
    const track = sender?.track;
    if (!sender || !track) return;
    this.restore = () => sender.replaceTrack(track);
    void sender.replaceTrack(null).catch(() => this.ports.failed());
    this.wait(this.audible ? AFTER_SOUND_MS : NO_SOUND_MS);
  }
  private wait(ms: number): void {
    this.cancel?.();
    this.cancel = this.ports.scheduler.after(ms, () => void this.release());
  }
}
