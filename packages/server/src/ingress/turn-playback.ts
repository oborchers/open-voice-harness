import type { Store } from '@ovh/core';
import type { LiveEvent, PlaybackProgress, Session, SessionId } from '@ovh/core/contracts';

type Turn = Extract<LiveEvent, { type: 'outputTurn' }>;
interface Evidence {
  clientGen: number;
  providerGen: number;
  playbackEpoch: number;
  lost: number;
  missing: number;
}
/** Confirm device rendering of the supplied audio range. Text alignment remains unknown. */
export class TurnPlayback {
  private latest: PlaybackProgress | undefined;
  private current: Evidence | undefined;
  private interrupted = false;
  /** The browser plays no sound. Rendering evidence then proves nothing about what was heard. */
  private soundOff = false;
  /** The sound was off at some point while the current turn played. */
  private silenced = false;
  /** Ended turns a stop reached before their confirmation. The next receipt settles them. */
  private stopped: Turn[] = [];
  private readonly pending: { turn: Turn; evidence: Evidence }[] = [];
  constructor(
    private readonly store: Store,
    private readonly id: SessionId,
  ) {}
  audio(session: Session): void {
    const latest = this.latest;
    const matching =
      latest?.clientGen === session.clientGen &&
      latest.providerGen === session.providerGen &&
      latest.playbackEpoch === session.playbackEpoch
        ? latest
        : undefined;
    if (!this.current) this.silenced = this.soundOff;
    this.current ??= {
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      playbackEpoch: session.playbackEpoch,
      lost: matching ? lostSamples(matching) : 0,
      missing: matching?.missing ?? 0,
    };
  }
  interrupt(): void {
    this.interrupted = this.current !== undefined;
    // Receipts arrive about once a second, so the latest one may predate the end of a turn.
    this.stopped.push(...this.pending.map(({ turn }) => turn));
    this.pending.length = 0;
  }
  /** The sound key. Turns that played with sound off at any time are never confirmed as played. */
  sound(off: boolean): void {
    this.soundOff = off;
    if (!off) return;
    this.pending.length = 0;
    this.stopped = [];
    this.silenced = this.current !== undefined;
  }
  reset(): void {
    this.silenced = false;
    this.current = this.latest = undefined;
    this.stopped = [];
    this.interrupted = false;
    this.pending.length = 0;
  }
  event(event: LiveEvent): void {
    if (event.type === 'outputTurn') this.turn(event);
  }
  private cut({ providerGen, responseId }: { providerGen: number; responseId: string }): void {
    this.store.markTranscript(this.id, providerGen, responseId, 'interrupted');
  }
  turn(turn: Turn): void {
    if (
      this.current &&
      !this.silenced &&
      !this.soundOff &&
      !this.interrupted &&
      !turn.interrupted &&
      turn.endPosition > turn.startPosition
    )
      this.pending.push({ turn, evidence: this.current });
    if (this.interrupted || turn.interrupted) this.cut(turn);
    this.current = undefined;
    this.interrupted = false;
    if (this.latest) this.confirm(this.latest);
  }
  receipt(progress: PlaybackProgress): void {
    // A receipt without a position proves nothing about what was heard.
    for (const turn of this.stopped)
      if (progress.samplePosition !== undefined && progress.samplePosition < turn.endPosition)
        this.cut(turn);
    this.stopped = [];
    this.confirm(progress);
  }
  private confirm(progress: PlaybackProgress): void {
    this.latest = progress;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const { turn, evidence } = this.pending[i]!;
      if (
        progress.clientGen === evidence.clientGen &&
        progress.providerGen === evidence.providerGen &&
        progress.playbackEpoch === evidence.playbackEpoch &&
        progress.state === 'running' &&
        progress.status !== 'interrupted' &&
        progress.evidence?.deviceKnown === true &&
        lostSamples(progress) === evidence.lost &&
        progress.missing === evidence.missing &&
        coversRange(progress, turn)
      ) {
        this.store.markTranscript(this.id, turn.providerGen, turn.responseId, 'played');
        this.pending.splice(i, 1);
      }
    }
  }
}

function lostSamples(progress: PlaybackProgress): number {
  return progress.discarded - (progress.quietTrimmed ?? 0);
}

function coversRange(progress: PlaybackProgress, turn: Turn): boolean {
  const quiet = progress.quietTrimmed ?? 0;
  return (
    quiet <= progress.discarded &&
    progress.rendered + quiet >= turn.endPosition - turn.startPosition &&
    (progress.samplePosition ?? -1) >= turn.endPosition
  );
}
