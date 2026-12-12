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
/** Attribute a complete turn to device rendering. This never proves human perception. */
export class TurnPlayback {
  private latest: PlaybackProgress | undefined;
  private current: Evidence | undefined;
  private interrupted = false;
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
    this.pending.length = 0;
  }
  reset(): void {
    this.current = this.latest = undefined;
    this.interrupted = false;
    this.pending.length = 0;
  }
  event(event: LiveEvent): void {
    if (event.type === 'outputTurn') this.turn(event);
  }
  turn(turn: Turn): void {
    if (
      this.current &&
      !this.interrupted &&
      !turn.interrupted &&
      turn.endPosition > turn.startPosition
    )
      this.pending.push({ turn, evidence: this.current });
    this.current = undefined;
    this.interrupted = false;
    if (this.latest) this.receipt(this.latest);
  }
  receipt(progress: PlaybackProgress): void {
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
        this.store.confirmTranscriptPlayback(this.id, turn.providerGen, turn.responseId);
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
