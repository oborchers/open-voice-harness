import type { MediaLog } from './media-log';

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
