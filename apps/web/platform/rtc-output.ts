/**
 * Count receiver samples and classify playout by the local stop window.
 * Every count comes from receiver counters and local state. None shows that sound reached anyone.
 */
export class RtcOutput {
  received = 0;
  /** Samples that left the jitter buffer while this page did not pause, silence or stop them. */
  unblocked = 0;
  discarded = 0;
  concealed = 0;
  observed = false;
  /** The sound is off: samples arrive and pass the jitter buffer, but nobody hears them. */
  private silenced = false;
  /** The sound key changed since the last sample, so that interval mixes heard and silent samples. */
  private changed = false;
  private lastRow: RTCInboundRtpStreamStats | undefined;
  private stopped = false;
  private stoppedMs = 0;
  private transitionAt: number;
  private sampledAt: number;

  constructor(now: number) {
    this.sampledAt = this.transitionAt = now;
  }

  silence(off: boolean): void {
    if (off === this.silenced) return;
    this.silenced = off;
    this.changed = true;
  }

  stop(stopped: boolean, now: number): void {
    if (this.stopped) this.stoppedMs += now - this.transitionAt;
    this.stopped = stopped;
    this.transitionAt = now;
  }

  sample(row: RTCInboundRtpStreamStats, now: number, paused: boolean): void {
    if (now < this.transitionAt) return;
    const previous = this.lastRow?.id === row.id ? this.lastRow : undefined;
    this.lastRow = row;
    this.received += increment(row.totalSamplesReceived, previous?.totalSamplesReceived);
    this.concealed += increment(row.concealedSamples, previous?.concealedSamples);
    const emitted = increment(row.jitterBufferEmittedCount, previous?.jitterBufferEmittedCount);
    this.observed ||= row.jitterBufferEmittedCount !== undefined;
    this.stop(this.stopped, now);
    const fraction = Math.min(1, this.stoppedMs / Math.max(1, now - this.sampledAt));
    const discarded = Math.round(emitted * fraction);
    this.discarded += discarded;
    if (!paused && !this.silenced && !this.changed) this.unblocked += emitted - discarded;
    this.changed = false;
    this.stoppedMs = 0;
    this.sampledAt = now;
  }
}

export function receiverAudio(stats: RTCStatsReport): RTCInboundRtpStreamStats | undefined {
  for (const row of stats.values() as Iterable<RTCInboundRtpStreamStats>) {
    if (row.type === 'inbound-rtp' && row.kind === 'audio') return row;
  }
}

function increment(current: number | undefined, previous: number | undefined): number {
  if (current === undefined) return 0;
  return Math.max(0, current - (previous ?? 0));
}
