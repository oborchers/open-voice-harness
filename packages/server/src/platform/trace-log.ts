import { Database } from 'bun:sqlite';
import { calls } from './trace-calls';
import type { Event, Record as StateRecord, SessionId, TypedMessage } from '@ovh/core/contracts';

/** The only schema this command reads. It never migrates: a server start does. */
const schemaVersion = 22;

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
  return {
    ...records(db),
    ...events(db),
    ...responses(db),
    ...calls(db),
    close: () => db.close(),
  };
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
    /** A read mark counts for the newest outcome only, as in the inbox. */
    isRead: (session: SessionId, id: string): boolean =>
      Boolean(
        db
          .query(
            `SELECT 1 FROM inbox_read_preferences WHERE record_id=?2 AND state='read'
            AND revision>=coalesce((SELECT max(sequence) FROM transcript WHERE session_id=?1
              AND (json_extract(value,'$.toolEvent.kind')='agent_result'
                OR (json_extract(value,'$.toolEvent.kind')='task_reply'
                AND json_extract(value,'$.toolEvent.state') IN ('completed','failed','cancelled','unknown')))
              AND coalesce(json_extract(value,'$.taskId'),json_extract(value,'$.toolEvent.callId'))=?2),0)`,
          )
          .get(session, id),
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
              AND (json_extract(value,'$.type') IN ('tool.requested','live.injectSent','content.fetched')
                OR json_extract(value,'$.data.id') IN (SELECT value FROM json_each(?3))
                OR json_extract(value,'$.data.callId') IN (SELECT value FROM json_each(?3))
                OR json_extract(value,'$.data.resultId') IN (SELECT value FROM json_each(?3)))
            ORDER BY seq`,
          )
          .all(JSON.stringify(types), from, JSON.stringify(ids)),
      ),
    /**
     * Where the history of a call begins: its creation, which comes before an approval wait and
     * before its `tool.requested`. Both are looked up backwards from the newest event.
     */
    createdAt: (call: string): number | undefined => {
      const asked = db
        .query(
          `SELECT seq FROM events WHERE json_extract(value,'$.type')='tool.requested'
          AND json_extract(value,'$.data.id')=? ORDER BY seq DESC LIMIT 1`,
        )
        .get(call) as { seq: number } | null;
      const created = db
        .query(
          `SELECT seq FROM events WHERE json_extract(value,'$.type')='record.changed' AND seq<=?
          AND json_extract(value,'$.data.id')=? AND json_extract(value,'$.data.state')='requested'
          ORDER BY seq DESC LIMIT 1`,
        )
        .get(asked?.seq ?? Number.MAX_SAFE_INTEGER, call) as { seq: number } | null;
      return created?.seq ?? asked?.seq;
    },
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
    batchLead: (attempt: string, from: number): string => {
      const created = db
        .query(
          `SELECT seq FROM events WHERE json_extract(value,'$.type')='record.changed' AND seq>=?
          AND json_extract(value,'$.data.id')=? ORDER BY seq LIMIT 1`,
        )
        .get(from, attempt) as { seq: number } | null;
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
    /** The newest tool calls, without the calls that only look up. Rows keep their order. */
    recentCalls: (limit: number): string[] =>
      (
        db
          .query(
            `SELECT id FROM records WHERE kind='call'
              AND json_extract(value,'$.data.name') NOT IN ('status','conversation_updates','recall')
            ORDER BY rowid DESC LIMIT ?`,
          )
          .all(limit) as { id: string }[]
      ).map(({ id }) => id),
  };
}

function responses(db: Database) {
  return {
    /**
     * When the model began another response in the delegation that asked for a tool, after its
     * result was stored. Only the two stored IDs connect them.
     */
    continuedAfter: (
      session: SessionId,
      providerGen: number,
      response: string,
      { requested, stored }: { requested: number; stored: number },
    ): string | undefined => {
      const same = `session_id=?1 AND json_extract(value,'$.type')='live.providerEvent'
        AND json_extract(value,'$.providerGen')=?2`;
      const asked = db
        .query(
          `SELECT json_extract(value,'$.data.delegationId') AS id FROM events WHERE ${same}
          AND seq<?3 AND json_extract(value,'$.data.responseId')=?4
          AND json_extract(value,'$.data.delegationId') IS NOT NULL ORDER BY seq DESC LIMIT 1`,
        )
        .get(session, providerGen, requested, response) as { id: string } | null;
      if (!asked) return;
      const next = db
        .query(
          `SELECT time FROM events WHERE ${same} AND seq>?3
          AND json_extract(value,'$.data.delegationId')=?4
          AND json_extract(value,'$.data.responseId')<>?5 ORDER BY seq LIMIT 1`,
        )
        .get(session, providerGen, stored, asked.id, response) as { time: string } | null;
      return next?.time;
    },
  };
}
