import type {
  Artifact,
  Clock,
  DatabasePort,
  FolderEvent,
  Identity,
  JsonValue,
  SessionId,
} from '../contracts';
import { Canvas } from '../canvas';
import type { EventScope } from '../event-scope';
import type { Kernel, LoggedEvent } from '../kernel';
import { artifactStored } from './canvas-inbox';
import { canvasSubject } from './canvas-subjects';

/** A call that was last seen longer ago cannot still run, also when its end was never stored. */
const staleCallMs = 60 * 60 * 1000;

/** What belongs to a working folder rather than to one conversation. */
export class Workspace {
  readonly canvas: Canvas;
  private canvasOn = () => false;
  constructor(
    private readonly kernel: Kernel,
    private readonly db: DatabasePort,
    private readonly clock: Clock,
    ids: Identity,
  ) {
    this.canvas = new Canvas({
      db,
      clock,
      ids,
      transaction: (work) => kernel.transaction(work),
      mutate: (scope, key, fingerprint, work) => kernel.mutate(scope, key, fingerprint, work),
      announce: (folder, type, refs, data) => void this.announce(folder, type, refs, data),
      subject: (folder, ref) => canvasSubject(db, folder, ref),
      callSince: (folder) => this.callSince(folder),
    });
  }
  /** The server says whether the canvas preview is on. While it is off, nothing enters an inbox. */
  followPreview(on: () => boolean): void {
    this.canvasOn = on;
  }
  /** Stores an artifact through `put` and tells the canvas of its folder. */
  storeArtifact(record: Artifact, put: () => void): void {
    this.kernel.transaction(() => {
      const prior = this.kernel.record(record.id) as Artifact | undefined;
      put();
      if (!this.canvasOn()) return;
      const inbox = {
        db: this.db,
        canvas: this.canvas,
        announce: (folder: string, refs: string[]) =>
          void this.announce(folder, 'canvas.changed', refs, {}),
      };
      artifactStored(inbox, this.kernel.session(record.sessionId).folder, prior, record);
    });
  }
  private callSince(folder: string): string | undefined {
    const { started } = this.db
      .query(
        `SELECT min(c.started_ms) AS started FROM conversation_calls c
        JOIN sessions s ON s.id=c.session_id
        WHERE s.folder=? AND EXISTS (SELECT 1 FROM conversation_calls o
          WHERE o.session_id=c.session_id AND o.call_id=c.call_id AND o.ended=0 AND o.seen_ms>=?)`,
      )
      .get(folder, Date.parse(this.clock.now()) - staleCallMs) as { started: number | null };
    return started === null ? undefined : new Date(started).toISOString();
  }
  /** Takes the texts and files of a conversation, or one of them, off the canvas for good. */
  releaseArtifacts(sessionId: SessionId, id?: string): void {
    const rows = this.db
      .query(
        `SELECT s.folder, r.id FROM records r JOIN sessions s ON s.id=r.session_id
        WHERE r.session_id=?1 AND r.id GLOB 'art_*' AND (?2 IS NULL OR r.id=?2)`,
      )
      .all(sessionId, id ?? null) as { folder: string; id: string }[];
    for (const row of rows) this.canvas.release(row.folder, row.id);
  }
  /** Announces a change of the working folder. */
  announce(
    folder: string,
    type: FolderEvent['type'],
    refs: string[],
    data: JsonValue,
  ): FolderEvent {
    return this.kernel.transaction(() =>
      this.kernel.appendFolder(folder, type, 'runtime', refs, data),
    );
  }
  /** Conversation and folder events in the order of the log. */
  feed(
    after: number,
    limit = Number.MAX_SAFE_INTEGER,
    sessionId?: SessionId,
    scope?: EventScope,
  ): LoggedEvent[] {
    return this.kernel.feed(after, limit, sessionId, scope);
  }
  subscribe(listener: (event: FolderEvent) => void): () => void {
    return this.kernel.subscribeFolder(listener);
  }
}
