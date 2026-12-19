import type { LiveEvent } from '@ovh/core/contracts';
import type { ClientPorts } from './ports';

/** Limits the replay warning to recovery and a short period of the resumed call. */
export class CallNotices {
  private replayGap = false;
  private latencyFault = false;
  private current = '';
  private cancel: (() => void) | undefined;

  constructor(private readonly ports: Pick<ClientPorts, 'status' | 'scheduler'>) {}

  status(key: string, message?: string): void {
    this.current = key;
    if (key === 'reconnecting') this.stopTimer();
    this.ports.status(key, message);
  }

  gap(active: boolean): void {
    this.replayGap = true;
    this.status('playback_replay_gap');
    if (active) this.expire();
  }

  connected(ready: string): void {
    this.status(this.replayGap ? 'playback_replay_gap' : ready);
    if (this.replayGap) this.expire();
  }

  observe(event: LiveEvent, phase: string): void {
    if (event.type === 'transcript' && phase === 'active' && event.text.trim()) this.spoken();
  }

  spoken(): void {
    if (!this.replayGap) return;
    this.replayGap = false;
    this.stopTimer();
    if (this.current === 'playback_replay_gap')
      this.status(this.latencyFault ? 'playback_latency_fault' : 'active');
  }

  latency(fault: boolean, phase: string): void {
    if (!this.replayGap && (fault || this.latencyFault))
      this.status(fault ? 'playback_latency_fault' : phase);
    this.latencyFault = fault;
  }

  reset(): void {
    this.stopTimer();
    this.replayGap = this.latencyFault = false;
  }

  private expire(): void {
    this.stopTimer();
    this.cancel = this.ports.scheduler.after(5000, () => this.spoken());
  }

  private stopTimer(): void {
    this.cancel?.();
    this.cancel = undefined;
  }
}
