import type { Database } from 'bun:sqlite';
import type { Event, SessionId } from '@ovh/core/contracts';

/** One voice call as stored for its duration, which outlives the event log. */
export interface StoredCall {
  id: string;
  sessionId: SessionId;
  startedMs: number;
  seenMs: number;
  durationMs: number;
  open: boolean;
  /** Nothing stored says when it ended, so its duration is a minimum. */
  endMissing?: boolean;
  /** The next call of the same conversation, which ends the events of this one. */
  nextStartedMs?: number;
}

interface Row {
  id: string;
  sessionId: SessionId;
  startedMs: number;
  seenMs: number;
  durationMs: number;
  openParts: number;
  /** Parts that are open or whose end nobody saw. */
  unsure: number;
}

const select = `SELECT call_id AS id, session_id AS sessionId, min(started_ms) AS startedMs,
  max(seen_ms) AS seenMs, sum(max(0,seen_ms-started_ms)) AS durationMs,
  sum(ended=0) AS openParts, sum(ended<>1) AS unsure FROM conversation_calls`;
const grouped = 'GROUP BY session_id, call_id';

export function calls(db: Database) {
  const next = db.query(
    `SELECT min(started_ms) AS at FROM conversation_calls
    WHERE session_id=? AND call_id<>? AND started_ms>=?`,
  );
  // A server that stopped or started since can no longer hold the call.
  const restarted = db.query(
    `SELECT 1 FROM events WHERE json_extract(value,'$.type') IN ('server.started','server.stopped')
    AND time>? LIMIT 1`,
  );
  const stored = ({ openParts, unsure, ...row }: Row): StoredCall => {
    const { at } = next.get(row.sessionId, row.id, row.startedMs) as { at: number | null };
    const open = openParts > 0 && at === null && !restarted.get(new Date(row.seenMs).toISOString());
    const endMissing = !open && unsure > 0;
    return { ...row, open, endMissing, ...(at ? { nextStartedMs: at } : {}) };
  };
  // The first event of a time. Its sequence bounds a read to the events of one call.
  const first = db.query('SELECT seq FROM events WHERE time>=? ORDER BY time,seq LIMIT 1');
  const seqAt = (time: string) =>
    (first.get(time) as { seq: number } | null)?.seq ?? Number.MAX_SAFE_INTEGER;
  return {
    recentVoiceCalls: (limit: number): StoredCall[] =>
      (
        db
          .query(`${select} ${grouped} ORDER BY startedMs DESC, max(rowid) DESC LIMIT ?`)
          .all(limit) as Row[]
      ).map(stored),
    voiceCall: (id: string): StoredCall | undefined => {
      const row = db.query(`${select} WHERE call_id=? ${grouped}`).get(id) as Row | null;
      return row ? stored(row) : undefined;
    },
    /** The events of one conversation in a span of time, of the given types. */
    eventsBetween: (
      session: SessionId,
      types: readonly string[],
      { from, to }: { from: string; to: string },
    ): Event[] =>
      (
        db
          .query(
            `SELECT value FROM events INDEXED BY events_session_seq
            WHERE session_id=?1 AND seq>=?2 AND seq<?3
            AND json_extract(value,'$.type') IN (SELECT value FROM json_each(?4)) ORDER BY seq`,
          )
          .all(session, seqAt(from), seqAt(to), JSON.stringify(types)) as { value: string }[]
      ).map(({ value }) => JSON.parse(value) as Event),
  };
}
