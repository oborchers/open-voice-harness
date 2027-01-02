import type {
  Artifact,
  Clock,
  DatabasePort,
  Digest,
  FolderEvent,
  Identity,
  JsonValue,
  SessionId,
} from '../contracts';
import { Canvas, DocumentRecords, Documents } from '../canvas';
import { Decisions, type DecisionRow } from '../decision';
import type { EventScope } from '../event-scope';
import type { Kernel, LoggedEvent } from '../kernel';
import { basisUse, namedByDecision } from './basis';
import { artifactStored, decisionStored, documentPublished } from './canvas-inbox';
import { canvasParts } from './canvas-parts';
import { canvasSubject, decisionLine, folderTopics, subjects } from './canvas-subjects';
import { Desk } from './desk';

/** A call that was last seen longer ago cannot still run, also when its end was never stored. */
const staleCallMs = 60 * 60 * 1000;

interface WorkspacePorts {
  db: DatabasePort;
  clock: Clock;
  ids: Identity;
  digest: Digest;
}

/** What belongs to a working folder rather than to one conversation. */
export class Workspace {
  readonly canvas: Canvas;
  readonly decisions: Decisions;
  readonly documents: Documents;
  readonly desk: Desk;
  private canvasOn = () => false;
  private fileName: (id: string) => string | undefined = () => undefined;
  private readonly db: DatabasePort;
  private readonly clock: Clock;
  constructor(
    private readonly kernel: Kernel,
    ports: WorkspacePorts,
  ) {
    const { db, clock, ids } = ports;
    this.db = db;
    this.clock = clock;
    const documentRecords = new DocumentRecords(db);
    this.canvas = new Canvas({
      db,
      clock,
      ids,
      transaction: (work) => kernel.transaction(work),
      mutate: (scope, key, fingerprint, work) => kernel.mutate(scope, key, fingerprint, work),
      announce: (folder, type, refs, data) => void this.announce(folder, type, refs, data),
      subject: (folder, ref) => canvasSubject(db, folder, ref),
      topics: (folder) => folderTopics(db, folder),
      parts: canvasParts(db, {
        decision: (folder, id) => this.decisions.get(folder, id),
        file: (id) => this.fileName(id),
      }),
      callSince: (folder) => this.callSince(folder),
    });
    this.decisions = new Decisions({
      ...ports,
      transaction: (work) => kernel.transaction(work),
      once: (scope, key, fingerprint, work) => kernel.mutate(scope, key, fingerprint, work),
      announce: (folder, type, refs) => void this.announce(folder, type, refs, {}),
      record: (id) => kernel.record(id),
      number: (folder, ref) => this.canvas.number(folder, ref),
      topics: (folder) => [
        ...recordTopics(db, folder).map((topic) => ({ topic })),
        ...documentRecords.topics(folder),
      ],
      saved: (prior, next) => this.decisionSaved(prior, next),
    });
    this.documents = new Documents({
      db,
      clock,
      ids,
      transaction: (work) => kernel.transaction(work),
      once: (scope, key, fingerprint, work) => kernel.mutate(scope, key, fingerprint, work),
      announce: (folder, refs) => void this.announce(folder, 'document.changed', refs, {}),
      number: (folder, ref) => this.canvas.number(folder, ref),
      published: (sheet, replaced) =>
        documentPublished(this.inbox(), sheet, replaced, this.canvasOn()),
      release: (folder, ref) => this.canvas.release(folder, ref),
      revised: (folder, sender, id) => this.canvas.follow(folder, sender, id),
      named: (folder, principal, id) => namedByDecision(db, folder, principal, id),
      decision: (folder, ref) => decisionLine(db, folder, ref),
      topics: (folder, name) => this.decisions.topics(folder, name),
    });
    this.desk = new Desk({
      db,
      clock,
      decisions: this.decisions,
      documents: this.documents,
      on: () => this.canvasOn(),
      callSince: (folder) => this.callSince(folder),
      present: (folder, refs, data) =>
        void this.announce(folder, 'canvas.present', refs, data as unknown as JsonValue),
    });
  }
  /** The server says whether the canvas preview is on. While it is off, nothing enters an inbox. */
  followPreview(on: () => boolean): void {
    this.canvasOn = on;
  }
  /** The server says what an uploaded file of the working folder is called. */
  followBasisNames(name: (id: string) => string | undefined): void {
    this.fileName = name;
  }
  /** What decisions and sheets still say, which keeps a file or a sheet that is only a basis. */
  basisUse(folder: string) {
    return basisUse(this.db, folder);
  }
  /** Stores an artifact through `put` and tells the canvas of its folder. */
  storeArtifact(record: Artifact, put: () => void): void {
    this.kernel.transaction(() => {
      const prior = this.kernel.record(record.id) as Artifact | undefined;
      put();
      if (!this.canvasOn()) return;
      const { folder } = this.kernel.session(record.sessionId);
      const called = this.callSession(folder) === record.sessionId;
      artifactStored(this.inbox(), { folder, called }, prior, record);
    });
  }
  /** Things of a working folder with the versions that they have now. */
  subjects(folder: string, refs: string[]) {
    return subjects(this.db, folder, refs);
  }
  /** The conversation of the call that runs in a working folder, the latest one. */
  callSession(folder: string): SessionId | undefined {
    return this.runningCall(folder)?.session;
  }
  private decisionSaved(prior: DecisionRow | undefined, next: DecisionRow): void {
    decisionStored(this.inbox(), prior, next, this.canvasOn());
  }
  private inbox() {
    return {
      db: this.db,
      canvas: this.canvas,
      announce: (folder: string, refs: string[]) =>
        void this.announce(folder, 'canvas.changed', refs, {}),
      present: (folder: string, ref: string) => {
        const data = { action: 'focus', screen: 'call', ref, reason: 'discussed' };
        void this.announce(folder, 'canvas.present', [ref], data);
      },
    };
  }
  private runningCall(folder: string): { started: number; session: SessionId } | undefined {
    const found = this.db
      .query(
        `SELECT min(c.started_ms) AS started, c.session_id AS session FROM conversation_calls c
        JOIN sessions s ON s.id=c.session_id
        WHERE s.folder=? AND EXISTS (SELECT 1 FROM conversation_calls o
          WHERE o.session_id=c.session_id AND o.call_id=c.call_id AND o.ended=0 AND o.seen_ms>=?)
        GROUP BY c.session_id ORDER BY max(c.seen_ms) DESC`,
      )
      .all(folder, Date.parse(this.clock.now()) - staleCallMs) as {
      started: number;
      session: SessionId;
    }[];
    const [latest] = found;
    if (!latest) return;
    return { session: latest.session, started: Math.min(...found.map(({ started }) => started)) };
  }
  private callSince(folder: string): string | undefined {
    const call = this.runningCall(folder);
    return call && new Date(call.started).toISOString();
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

/** The topics of tasks, messages and artifacts in the conversations of a working folder. */
function recordTopics(db: DatabasePort, folder: string): string[] {
  const rows = db
    .query(
      `SELECT DISTINCT json_extract(records.value,'$.data.topic') AS topic FROM records
      JOIN sessions ON sessions.id=records.session_id
      WHERE sessions.folder=? AND json_type(records.value,'$.data.topic')='text'`,
    )
    .all(folder) as { topic: string }[];
  return rows.map(({ topic }) => topic);
}
