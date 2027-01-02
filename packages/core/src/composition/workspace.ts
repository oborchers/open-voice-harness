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
import { canvasSubject, decisionLine, folderTopics } from './canvas-subjects';
import { itemsOf, orderThing, type FolderFiles } from './order-things';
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
  private files: FolderFiles = () => undefined;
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
      subject: (folder, ref) => canvasSubject({ db, file: (id) => this.files(id) }, folder, ref),
      topics: (folder) => folderTopics(db, folder),
      parts: canvasParts(db, {
        decision: (folder, id) => this.decisions.get(folder, id),
        file: (id) => this.files(id),
      }),
      callSince: (folder) => this.callSince(folder),
      orders: {
        give: (...order) => this.decisions.orders.give(...order),
        withdraw: (...order) => this.decisions.orders.withdraw(...order),
        latest: (folder, ref) => this.decisions.orders.latest(folder, ref),
        recipients: (folder) => this.decisions.orders.recipients(folder),
      },
    });
    this.decisions = new Decisions({
      ...ports,
      transaction: (work) => kernel.transaction(work),
      once: (scope, key, fingerprint, work) => kernel.mutate(scope, key, fingerprint, work),
      announce: (folder, type, refs) => void this.announce(folder, type, refs, {}),
      record: (id) => kernel.record(id),
      number: (folder, ref) => this.canvas.number(folder, ref),
      topics: (folder) => this.carriedTopics(folder, documentRecords),
      filed: (folder, key, sent) => this.canvas.filed(folder, key, sent),
      saved: (prior, next) => this.decisionSaved(prior, next),
      describe: (folder, ref) =>
        orderThing(
          { db, record: (id) => kernel.record(id), file: (id) => this.files(id) },
          folder,
          ref,
        ),
      sent: (folder, refs) => {
        const items = itemsOf(db, folder, refs);
        if (items.length) this.inbox().announce(folder, items);
      },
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
      filed: (folder, key, sent) => this.canvas.filed(folder, key, sent),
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
  /** Topics that things beside decisions carry, and those that things were filed under. */
  private carriedTopics(folder: string, documents: DocumentRecords) {
    return [
      ...recordTopics(this.db, folder).map((topic) => ({ topic })),
      ...documents.topics(folder),
      ...this.canvas.filedTopics(folder),
    ];
  }
  /** The server says whether the canvas preview is on. While it is off, nothing enters an inbox. */
  followPreview(on: () => boolean): void {
    this.canvasOn = on;
  }
  /** The server says what it holds about an uploaded file of the working folder. */
  followBasisFiles(files: FolderFiles): void {
    this.files = files;
  }
  /** What still says a file or sheet of the working folder, which keeps it. */
  basisUse(folder: string) {
    return basisUse(this.db, folder);
  }
  /** Stores an artifact through `put` and tells the canvas of its folder. */
  storeArtifact(record: Artifact, put: () => void): void {
    this.kernel.transaction(() => {
      const prior = this.kernel.record(record.id) as Artifact | undefined;
      put();
      if (!this.canvasOn()) return;
      artifactStored(this.inbox(), this.kernel.session(record.sessionId).folder, prior, record);
    });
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
    };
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
