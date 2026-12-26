import type { DeviceState } from '../client/ports';
import { MediaLog } from './media-log';

/** The reports of one call device, all on one clock and through one place. */
export class DeviceLog {
  readonly media: MediaLog;
  readonly microphone: MicrophoneLog;

  constructor(now: () => number, send: (state: DeviceState) => void) {
    this.media = new MediaLog(now, send);
    this.microphone = new MicrophoneLog(this.media);
  }
}

/** Reports the microphone once per change of what it sends or why it does not. */
export class MicrophoneLog {
  private paused = '';

  constructor(private readonly log: MediaLog) {}

  enabled(enabled: boolean, reason: string): void {
    const paused = enabled ? '' : reason;
    if (paused === this.paused) return;
    this.paused = paused;
    this.log.intervention('microphone', enabled ? 'released' : 'paused', reason);
  }

  replaced(reason: string): void {
    this.log.intervention('microphone', 'replaced', reason);
  }
}
