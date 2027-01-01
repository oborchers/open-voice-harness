import { InputError } from '../contracts';
import { initializeSchema } from '../sqlite-schema';
import type {
  Clock,
  DatabasePort,
  Event,
  FolderEvent,
  JsonValue,
  Record as StateRecord,
  Session,
  SessionId,
} from '../contracts';
import { parseEvent, parseFolderEvent, parseRecord, parseSession } from '../validation';
import { eventQuery, type EventScope } from '../event-scope';
import { eventCount } from '../event-versions';
import { Conflict, CursorExpired } from '../kernel-errors';

type Row = { value: string };
/** One entry of the shared event log: of a conversation, or of the working folder itself. */
export type LoggedEvent = Event | FolderEvent;
interface KernelOptions {
  scrub?: { text(value: string): string; data(value: unknown): unknown };
}

export class Kernel {
  private depth = 0;
  private publishing = false;
  private readonly listeners = new Set<(event: Event) => void>();
  private readonly folderListeners = new Set<(event: FolderEvent) => void>();
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
    private readonly options: KernelOptions,
  ) {
    initializeSchema(db);
  }
  session(id: SessionId): Session {
    const session = this.findSession(id);
    if (!session) throw new Error('Session not found');
    return session;
  }
  findSession(id: SessionId): Session | undefined {
    const row = this.db.query('SELECT value FROM sessions WHERE id=?').get(id) as Row | null;
    if (!row) return;
    return parseSession(JSON.parse(row.value));
  }
  transaction<T>(work: () => T): T {
    const heard = this.listeners.size + this.folderListeners.size;
    const before = this.depth === 0 && !this.publishing && heard ? this.watermark() : undefined;
    this.depth++;
    let result: T;
    try {
      result = this.db.transaction(work);
    } finally {
      this.depth--;
    }
    if (before !== undefined) this.publish(before);
    return result;
  }
  private publish(cursor: number): void {
    this.publishing = true;
    try {
      for (;;) {
        const events = this.feed(cursor, 64);
        if (!events.length) return;
        for (const event of events) {
          cursor = event.seq;
          if ('sessionId' in event) this.notify(this.listeners, event);
          else this.notify(this.folderListeners, event);
        }
      }
    } finally {
      this.publishing = false;
    }
  }
  private notify<T>(listeners: Set<(event: T) => void>, event: T): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        listeners.delete(listener);
      }
    }
  }
  append(session: Session, type: string, source: string, refs: string[], data: unknown): Event {
    const time = this.clock.now();
    this.db
      .query('INSERT INTO events(session_id,time,value) VALUES(?,?,?)')
      .run(session.id, time, '{}');
    const { seq } = this.db.query('SELECT last_insert_rowid() AS seq').get() as { seq: number };
    const event = parseEvent({
      schemaVersion: 1,
      seq,
      time,
      type,
      sessionId: session.id,
      source: this.options.scrub?.text(source) ?? source,
      refs,
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      data: this.options.scrub?.data(data) ?? data,
    });
    this.db.query('UPDATE events SET value=? WHERE seq=?').run(JSON.stringify(event), seq);
    return event;
  }
  /** Logs a change of the working folder. It shares the cursor of the conversation events. */
  appendFolder(
    folder: string,
    type: FolderEvent['type'],
    source: string,
    refs: string[],
    data: JsonValue,
  ): FolderEvent {
    const time = this.clock.now();
    this.db.query('INSERT INTO events(folder,time,value) VALUES(?,?,?)').run(folder, time, '{}');
    const { seq } = this.db.query('SELECT last_insert_rowid() AS seq').get() as { seq: number };
    const event = parseFolderEvent({
      schemaVersion: 1,
      seq,
      time,
      type,
      folder,
      source: this.options.scrub?.text(source) ?? source,
      refs,
      data: this.options.scrub?.data(data) ?? data,
    });
    this.db.query('UPDATE events SET value=? WHERE seq=?').run(JSON.stringify(event), seq);
    return event;
  }
  incrementEventCount(id: SessionId, seq: number, type: string): void {
    // Keep the original cursor. A fresh report reads the accumulated count.
    this.db
      .query(
        `UPDATE events
         SET value=json_set(value, '$.data.count', json_extract(value, '$.data.count') + 1)
         WHERE seq=? AND session_id=? AND json_extract(value, '$.type')=?`,
      )
      .run(seq, id, type);
  }
  idempotentResult<T>(scope: string, key: string): T | undefined {
    const row = this.replay(scope, key);
    return row ? (JSON.parse(row.result) as T) : undefined;
  }
  private replay(scope: string, key: string) {
    const row = this.db
      .query('SELECT fingerprint,result FROM idempotency WHERE scope=? AND key=?')
      .get(scope, key) as { fingerprint: string; result: string } | null;
    if (row?.result === '') throw new Conflict('Idempotency key belongs to deleted content');
    return row;
  }
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T {
    if (!key.trim()) throw new InputError('Idempotency-Key is required');
    return this.transaction(() => {
      const prior = this.replay(scope, key);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new Conflict('Idempotency key reused for a different request');
        return JSON.parse(prior.result) as T;
      }
      const value = work();
      this.db
        .query('INSERT INTO idempotency VALUES(?,?,?,?)')
        .run(scope, key, fingerprint, JSON.stringify(value));
      return value;
    });
  }
  watermark(): number {
    return (
      this.db
        .query("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='events'),0) AS seq")
        .get() as { seq: number }
    ).seq;
  }
  record(id: string): StateRecord | undefined {
    const row = this.db.query('SELECT value FROM records WHERE id=?').get(id) as Row | null;
    return row ? parseRecord(JSON.parse(row.value)) : undefined;
  }
  records(id: SessionId): StateRecord[] {
    return (this.db.query('SELECT value FROM records WHERE session_id=?').all(id) as Row[]).map(
      (row) => parseRecord(JSON.parse(row.value)),
    );
  }
  matchRecords<T extends StateRecord>(
    id: SessionId,
    predicate: string,
    bindings: (string | null)[] = [],
    index?: string,
  ): T[] {
    return (
      this.db
        .query(
          `SELECT value FROM records${index ? ` INDEXED BY ${index}` : ''} WHERE session_id=? AND ${predicate} ORDER BY rowid`,
        )
        .all(id, ...bindings) as Row[]
    ).map((row) => parseRecord(JSON.parse(row.value)) as T);
  }
  eventCount(id: SessionId, type: string): number {
    return eventCount(this.db, id, type);
  }
  validateCursor(after: number): void {
    const { floor } = this.db.query('SELECT floor FROM retention').get() as { floor: number };
    if (!Number.isSafeInteger(after) || after < 0 || after > this.watermark())
      throw new InputError('Invalid event cursor');
    if (after < floor) throw new CursorExpired('Event cursor expired; take a new snapshot');
  }
  replayExceeds(after: number, limit: number, sessionId?: SessionId, scope?: EventScope): boolean {
    const { where, values } = eventQuery(after, sessionId, scope, true);
    return Boolean(
      this.db
        .query(`SELECT 1 FROM events WHERE ${where} ORDER BY seq LIMIT 1 OFFSET ?`)
        .get(...values, limit),
    );
  }
  /** Events of conversations only. Folder events need `feed`. */
  events(
    after: number,
    limit = Number.MAX_SAFE_INTEGER,
    sessionId?: SessionId,
    scope?: EventScope,
  ): Event[] {
    return this.rows(after, limit, eventQuery(after, sessionId, scope)).map(parseEvent);
  }
  /**
   * Conversation and folder events in the order of the log. A scope takes folder events with
   * `folderEvents`; without scope and conversation the feed holds everything.
   */
  feed(
    after: number,
    limit = Number.MAX_SAFE_INTEGER,
    sessionId?: SessionId,
    scope?: EventScope,
  ): LoggedEvent[] {
    return this.rows(after, limit, eventQuery(after, sessionId, scope, true)).map((value) =>
      typeof value === 'object' && value !== null && 'folder' in value
        ? parseFolderEvent(value)
        : parseEvent(value),
    );
  }
  private rows(after: number, limit: number, query: ReturnType<typeof eventQuery>): unknown[] {
    this.validateCursor(after);
    const rows = this.db
      .query(`SELECT value FROM events WHERE ${query.where} ORDER BY seq LIMIT ?`)
      .all(...query.values, limit) as Row[];
    return rows.map((row): unknown => JSON.parse(row.value));
  }
  prune(limit = 512): boolean {
    const cutoff = new Date(Date.parse(this.clock.now()) - 30 * 24 * 60 * 60 * 1000).toISOString();
    return this.db.transaction(() => {
      const removed = this.db
        .query(
          `DELETE FROM events WHERE seq IN (
        SELECT seq FROM events INDEXED BY events_time_seq WHERE time<? ORDER BY time,seq LIMIT ?
      ) RETURNING seq`,
        )
        .all(cutoff, limit) as { seq: number }[];
      if (removed.length)
        this.db
          .query('UPDATE retention SET floor=max(floor,?)')
          .run(Math.max(...removed.map(({ seq }) => seq)));
      return removed.length === limit;
    });
  }
  subscribe(listener: (event: Event) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  subscribeFolder(listener: (event: FolderEvent) => void): () => void {
    this.folderListeners.add(listener);
    return () => {
      this.folderListeners.delete(listener);
    };
  }
  insertSession(session: Session, folder: string): void {
    this.db
      .query('INSERT INTO sessions VALUES(?,?,?)')
      .run(session.id, folder, JSON.stringify(session));
  }
  saveSession(session: Session): void {
    this.db
      .query('UPDATE sessions SET value=? WHERE id=?')
      .run(JSON.stringify(session), session.id);
  }
  /**
   * Keeps bookkeeping that no reader of the event log needs, such as the time of the next status
   * check. It writes an existing record and appends no event.
   */
  noteRecord(record: StateRecord): void {
    const value = parseRecord(record);
    this.db
      .query('UPDATE records SET value=? WHERE id=? AND session_id=?')
      .run(JSON.stringify(value), value.id, value.sessionId);
  }
  putRecord(record: StateRecord) {
    const value = parseRecord(record);
    const prior = this.db
      .query("SELECT session_id,json_extract(value,'$.state') AS state FROM records WHERE id=?")
      .get(value.id) as {
      session_id: string;
      state: string;
    } | null;
    if (prior && prior.session_id !== value.sessionId)
      throw new Conflict('Record belongs to another session');
    const session = this.session(value.sessionId);
    const encoded = JSON.stringify(value);
    this.db
      .query(
        'INSERT INTO records(id,session_id,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      )
      .run(value.id, value.sessionId, encoded);
    this.append(session, 'record.changed', 'runtime', [value.id], JSON.parse(encoded));
    return { value, prior, session };
  }
  removeSessionRecords(id: SessionId): void {
    this.db.query('DELETE FROM records WHERE session_id=?').run(id);
  }
  removeSessionEvents(id: SessionId): void {
    this.db.query('DELETE FROM events WHERE session_id=?').run(id);
  }
  removeSession(id: SessionId): void {
    this.db.query('DELETE FROM sessions WHERE id=?').run(id);
  }
  clearListeners(): void {
    this.listeners.clear();
    this.folderListeners.clear();
  }
  close(): void {
    this.db.close();
  }
}
