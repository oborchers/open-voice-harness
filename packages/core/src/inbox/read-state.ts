import type { Artifact, CallId, ContentRef, DatabasePort, SessionId, TaskId } from '../contracts';

/** What the owner needs from the store: one transaction for a mark, its acceptance and its event. */
export interface ReadStateStorePort {
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
}

/** Message accepts what a model fetched. The inbox writes no records itself. */
export type AcceptRetrieved = (ids: readonly string[], time: string) => void;

/** One inbox entry at one version of its content. Messages have revision zero. */
export type ReadRef = ContentRef;

/** Content on its way to the model, together with the versions it stands for. */
export type Carried<T> = { content: T; refs: readonly ReadRef[] };

/**
 * Every way inbox content reaches the model. A new way needs a name here, and the table of read
 * paths in the tests then fails to type-check until it has a case for it.
 */
export type ReadPath =
  | 'announcement'
  | 'agent_result'
  | 'mcp_result'
  | 'conversation_updates'
  | 'inbox_tool'
  | 'artifact_tool'
  | 'typed_turn'
  | 'text_change'
  | 'call_brief';

type Query = { sql: string; values: (string | number | null)[] };

/**
 * What a model has once it got the wording of this version: the last one another sender wrote.
 * A text that no other sender wrote has nothing to mark.
 */
export function artifactRead({ id, data }: Artifact): ReadRef[] {
  return data.received ? [{ id, revision: data.received.revision }] : [];
}

/**
 * The one owner of the read state. Every path reports here and none of them writes on its own.
 * A read, by the model or the user, never takes back a choice the user made for that version.
 */
export class ReadState {
  constructor(
    private readonly db: DatabasePort,
    private readonly store: ReadStateStorePort,
    private readonly outcome: (session: SessionId, id: TaskId | CallId) => ReadRef | undefined,
    private readonly accept: AcceptRetrieved,
  ) {}

  /** The model got the content that stands for these versions. */
  conveyed(session: SessionId, refs: readonly ReadRef[], _path: ReadPath): void {
    this.markRead(session, refs);
  }

  /** The model fetched the result of a task or a call. */
  conveyedOutcome(session: SessionId, id: TaskId | CallId, path: ReadPath): ReadRef | undefined {
    const ref = this.outcome(session, id);
    if (ref) this.conveyed(session, [ref], path);
    return ref;
  }

  /**
   * A tool handed notices, questions and results to the model. Accepting the notices and marking
   * their versions commit together, before observers receive an event.
   */
  retrieved(session: SessionId, refs: readonly ReadRef[], time: string, path: ReadPath): void {
    this.store.transaction(() => {
      this.accept(
        refs.map(({ id }) => id),
        time,
      );
      this.conveyed(session, refs, path);
    });
  }

  /** The user saw these versions. */
  seen(session: SessionId, refs: readonly ReadRef[]): void {
    this.markRead(session, refs);
  }

  /**
   * The user's own choice. It holds until the next version or the next choice, so it is stored
   * also where an entry without a mark already shows as unread.
   */
  choose(session: SessionId, { id, revision }: ReadRef, state: 'read' | 'unread'): void {
    this.store.transaction(() => {
      this.db
        .query(
          `INSERT INTO inbox_read_preferences(record_id,revision,state) VALUES(?,?,?)
          ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,state=excluded.state
          WHERE inbox_read_preferences.revision!=excluded.revision
            OR inbox_read_preferences.state!=excluded.state`,
        )
        .run(id, revision, state);
      if (this.changes() > 0) this.changed(session);
    });
  }

  /** The user's "mark all as read". Returns how many entries of the query changed. */
  chooseAll({ sql, values }: Query): number {
    this.db
      .query(
        `INSERT INTO inbox_read_preferences(record_id,revision,state)
      SELECT id,revision,'read' FROM (${sql}) items
      WHERE NOT EXISTS (SELECT 1 FROM inbox_read_preferences p
        WHERE p.record_id=items.id AND p.revision=items.revision AND p.state='read')
      ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,state=excluded.state`,
      )
      .run(...values);
    return this.changes();
  }

  /**
   * Marks a newer revision, and an entry of unknown status from before read tracking. A read or
   * unread state of the same revision stays as it is.
   */
  private markRead(session: SessionId, refs: readonly ReadRef[]): void {
    if (!refs.length) return;
    this.store.transaction(() => {
      let changed = false;
      for (const { id, revision } of refs) {
        this.db
          .query(
            `INSERT INTO inbox_read_preferences(record_id,revision,state)
          SELECT id,?,'read' FROM records WHERE id=?
            ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,state='read'
            WHERE inbox_read_preferences.revision<excluded.revision
              OR (inbox_read_preferences.revision=excluded.revision
                AND inbox_read_preferences.state='unknown')`,
          )
          .run(revision, id);
        changed = this.changes() > 0 || changed;
      }
      if (changed) this.changed(session);
    });
  }

  private changes(): number {
    return (this.db.query('SELECT changes() AS total').get() as { total: number }).total;
  }

  private changed(session: SessionId): void {
    this.store.recordEvent(session, 'inbox.changed', {});
  }
}
