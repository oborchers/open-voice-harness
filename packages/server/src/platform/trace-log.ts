import { Database } from 'bun:sqlite';
import type { Event, Record as StateRecord, SessionId, TypedMessage } from '@ovh/core/contracts';

/** The only schema this command reads. It never migrates: a server start does. */
const schemaVersion = 21;

type Value = { value: string };
const parsed = <T>(rows: unknown[]) => (rows as Value[]).map(({ value }) => JSON.parse(value) as T);

/** Read recorded work without initializing or writing runtime state. */
export function openTraceLog(path: string) {
  const db = new Database(path, { readonly: true, strict: true });
  try {
    db.exec('PRAGMA query_only=1');
    const { user_version: found } = db.query('PRAGMA user_version').get() as {
      user_version: number;
    };
    if (found !== schemaVersion)
      throw new Error(
        `SQLite schema version ${found} cannot be traced. Start the server once to upgrade it.`,
      );
  } catch (error) {
    db.close();
    throw error;
  }
  return { ...records(db), ...events(db), close: () => db.close() };
}

function records(db: Database) {
  const list = (sql: string, ...values: string[]) =>
    parsed<StateRecord>(db.query(sql).all(...values));
  return {
    record: (id: string): StateRecord | undefined =>
      list('SELECT value FROM records WHERE id=?', id)[0],
    /** Messages that announce this work: its task, call or request. */
    messagesAbout: (session: SessionId, id: string) =>
      list(
        `SELECT value FROM records WHERE session_id=?1 AND kind='msg'
          AND (json_extract(value,'$.data.originId')=?2 OR json_extract(value,'$.data.requestId')=?2)
          ORDER BY rowid`,
        session,
        id,
      ),
    attemptsOf: (session: SessionId, message: string) =>
      list(
        `SELECT value FROM records WHERE session_id=?1 AND kind='att'
          AND json_extract(value,'$.data.messageId')=?2 ORDER BY rowid`,
        session,
        message,
      ),
    /** Tool calls whose stored result may name this task. The caller compares the exact field. */
    submittersOf: (session: SessionId, task: string) =>
      list(
        `SELECT value FROM records WHERE session_id=?1 AND kind='call'
          AND json_extract(value,'$.data.name')='agent_submit' AND instr(value,?2)>0`,
        session,
        task,
      ),
    typed: (id: string): { sessionId: SessionId; message: TypedMessage } | undefined => {
      const row = db.query('SELECT session_id,value FROM typed_inputs WHERE id=?').get(id) as
        (Value & { session_id: SessionId }) | null;
      if (row) return { sessionId: row.session_id, message: JSON.parse(row.value) as TypedMessage };
    },
    typedCalls: (session: SessionId, typed: string) =>
      list(
        `SELECT value FROM records WHERE session_id=?1 AND kind='call'
          AND json_extract(value,'$.data.typedMessageId')=?2 ORDER BY rowid`,
        session,
        typed,
      ),
    isRead: (id: string): boolean =>
      Boolean(
        db.query(`SELECT 1 FROM inbox_read_preferences WHERE record_id=? AND state='read'`).get(id),
      ),
  };
}

function events(db: Database) {
  return {
    /**
     * Events of the given types that carry one of these IDs in a known field. Tool requests and
     * sent injections name IDs inside lists or arguments, so all of them come back.
     */
    events: (types: readonly string[], ids: readonly string[], from: number): Event[] =>
      parsed<Event>(
        db
          .query(
            `SELECT value FROM events
            WHERE json_extract(value,'$.type') IN (SELECT value FROM json_each(?1)) AND seq>=?2
              AND (json_extract(value,'$.type') IN ('tool.requested','live.injectSent')
                OR json_extract(value,'$.data.id') IN (SELECT value FROM json_each(?3))
                OR json_extract(value,'$.data.callId') IN (SELECT value FROM json_each(?3)))
            ORDER BY seq`,
          )
          .all(JSON.stringify(types), from, JSON.stringify(ids)),
      ),
    requestOf: (call: string): number | undefined =>
      (
        db
          .query(
            `SELECT seq FROM events WHERE json_extract(value,'$.type')='tool.requested'
            AND json_extract(value,'$.data.id')=? ORDER BY seq LIMIT 1`,
          )
          .get(call) as { seq: number } | null
      )?.seq,
    seqAt: (time: string): number | undefined =>
      (
        db.query('SELECT seq FROM events WHERE time>=? ORDER BY time,seq LIMIT 1').get(time) as {
          seq: number;
        } | null
      )?.seq,
    providerOpened: (session: SessionId): Event[] =>
      parsed<Event>(
        db
          .query(
            `SELECT value FROM events WHERE session_id=?
            AND json_extract(value,'$.type')='provider.opened' ORDER BY seq`,
          )
          .all(session),
      ),
    /**
     * The first attempt of the batch that was claimed together with this one. A batch writes its
     * attempts in one transaction, and the model receives it under the first attempt's ID.
     */
    batchLead: (attempt: string): string => {
      const created = db
        .query(
          `SELECT seq FROM events WHERE json_extract(value,'$.type')='record.changed'
          AND json_extract(value,'$.data.id')=? ORDER BY seq LIMIT 1`,
        )
        .get(attempt) as { seq: number } | null;
      let lead = attempt;
      const before = db.query('SELECT value FROM events WHERE seq=?');
      for (let seq = (created?.seq ?? 0) - 1; seq > 0; seq--) {
        const row = before.get(seq) as Value | null;
        const event = row && (JSON.parse(row.value) as Event);
        const data = event?.data as { id?: string; state?: string } | null | undefined;
        if (event?.type !== 'record.changed' || !data?.id?.startsWith('att_')) break;
        if (data.state !== 'pending') break;
        lead = data.id;
      }
      return lead;
    },
    /** The newest tool calls that still have their record, without the calls that only look up. */
    recentCalls: (limit: number): string[] =>
      (
        db
          .query(
            `SELECT json_extract(value,'$.data.id') AS id FROM events
            WHERE json_extract(value,'$.type')='tool.requested'
              AND json_extract(value,'$.data.name') NOT IN ('status','conversation_updates')
              AND EXISTS (SELECT 1 FROM records WHERE records.id=json_extract(events.value,'$.data.id'))
            ORDER BY seq DESC LIMIT ?`,
          )
          .all(limit) as { id: string }[]
      ).map(({ id }) => id),
  };
}
