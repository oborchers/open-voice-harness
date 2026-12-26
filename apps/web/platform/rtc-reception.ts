import type { ReceptionReport } from './media-log';

type Mark =
  | 'announced'
  | 'stream'
  | 'packet'
  | 'unmuted'
  | 'muted'
  | 'playing'
  | 'paused'
  | 'waiting'
  | 'sound';

/** A pause this long in the packets makes the next one a new first packet. */
const packetGapMs = 600;

/** Collects the marks of one answer on one media connection and reports them once. */
export class RtcReception {
  private marks: Omit<ReceptionReport, 'connection' | 'packetsDiscarded'> = {};
  private packets = 0;
  private packetAt = -Infinity;
  private discarded = 0;
  private reportedDiscarded = 0;

  constructor(
    private readonly connection: number,
    private readonly now: () => number,
    private readonly report: (reception: ReceptionReport) => void,
    private readonly silentTrack?: () => string,
  ) {}

  mark(name: Mark): void {
    if (name === 'sound' && this.marks.soundMs === undefined && this.silentTrack)
      this.marks.silentTrack = this.silentTrack();
    this.marks[`${name}Ms`] ??= this.now();
  }

  /** A second announcement belongs to the next answer, even if this one never made a sound. */
  announced(): void {
    if (this.marks.announcedMs !== undefined) this.flush();
    this.mark('announced');
  }

  receiver(row: RTCInboundRtpStreamStats): void {
    const packets = row.packetsReceived ?? 0;
    if (packets > this.packets) {
      if (this.now() - this.packetAt >= packetGapMs) this.mark('packet');
      this.packetAt = this.now();
      this.packets = packets;
    }
    this.discarded = row.packetsDiscarded ?? this.discarded;
  }

  /** The answer is over once the received sound stayed quiet. */
  quiet(): void {
    if (this.marks.soundMs !== undefined) this.flush();
  }

  flush(): void {
    const packetsDiscarded = Math.max(0, this.discarded - this.reportedDiscarded);
    if (!Object.keys(this.marks).length && !packetsDiscarded) return;
    this.report({ connection: this.connection, ...this.marks, packetsDiscarded });
    this.reportedDiscarded = this.discarded;
    this.marks = {};
  }
}

/** Track and element handlers. They only take marks, and `changed` keeps the health check. */
export function watchReception(
  reception: RtcReception,
  track: MediaStreamTrack,
  audio: HTMLAudioElement,
  changed: (() => void) | undefined,
): void {
  reception.mark('stream');
  track.onmute = () => reception.mark('muted');
  track.onunmute = () => reception.mark('unmuted');
  audio.onwaiting = () => reception.mark('waiting');
  audio.onplaying = () => {
    reception.mark('playing');
    changed?.();
  };
  audio.onpause = () => {
    reception.mark('paused');
    changed?.();
  };
}
