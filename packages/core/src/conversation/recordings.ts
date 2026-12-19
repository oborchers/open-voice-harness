import type { DatabasePort, SessionId } from '../contracts';
interface Row {
  value: string;
}
export interface LiveRecordingCheckpoint {
  id: string;
  signature: string;
  overrides: string[];
  contextTokens: number;
  through: number;
  missing: { sequence: number; prefix?: number }[];
  finalizedAt: number;
}

interface PendingRecording {
  result: Promise<LiveRecordingCheckpoint | undefined>;
  settle(value?: LiveRecordingCheckpoint): void;
}
export class Recordings {
  private readonly recordings = new Map<SessionId, PendingRecording>();
  constructor(private readonly db: DatabasePort) {}
  recording(
    id: SessionId,
  ): LiveRecordingCheckpoint | Promise<LiveRecordingCheckpoint | undefined> | undefined {
    const pending = this.recordings.get(id);
    if (pending) return pending.result;
    const row = this.db
      .query('SELECT value FROM live_recordings WHERE session_id=?')
      .get(id) as Row | null;
    return row ? (JSON.parse(row.value) as LiveRecordingCheckpoint) : undefined;
  }
  beginRecording(id: SessionId): (value?: () => LiveRecordingCheckpoint | undefined) => void {
    this.discardRecording(id);
    let settle!: PendingRecording['settle'];
    const result = new Promise<LiveRecordingCheckpoint | undefined>((resolve) => {
      settle = resolve;
    });
    const pending = { result, settle };
    this.recordings.set(id, pending);
    return (value) => {
      if (this.recordings.get(id) !== pending) return;
      this.recordings.delete(id);
      const checkpoint = value?.();
      if (checkpoint)
        this.db
          .query('INSERT INTO live_recordings VALUES(?,?)')
          .run(id, JSON.stringify(checkpoint));
      settle(checkpoint);
    };
  }
  discardRecording(id: SessionId): void {
    this.recordings.get(id)?.settle();
    this.recordings.delete(id);
    this.db.query('DELETE FROM live_recordings WHERE session_id=?').run(id);
  }
  stopRecordings(): void {
    for (const pending of this.recordings.values()) pending.settle();
    this.recordings.clear();
  }
}
