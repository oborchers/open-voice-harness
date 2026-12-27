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
}

const select = `SELECT call_id AS id, session_id AS sessionId, min(started_ms) AS startedMs,
  max(seen_ms) AS seenMs, sum(max(0,seen_ms-started_ms)) AS durationMs,
  sum(ended=0) AS openParts FROM conversation_calls`;
const grouped = 'GROUP BY session_id, call_id';

export function calls(db: Database) {
  const next = db.query(
    `SELECT min(started_ms) AS at FROM conversation_calls
    WHERE session_id=? AND call_id<>? AND started_ms>=?`,
  );
  const stored = ({ openParts, ...row }: Row): StoredCall => {
    const { at } = next.get(row.sessionId, row.id, row.startedMs) as { at: number | null };
    return { ...row, open: openParts > 0 && at === null, ...(at ? { nextStartedMs: at } : {}) };
  };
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
            `SELECT value FROM events WHERE session_id=?1 AND time>=?2 AND time<?3
            AND json_extract(value,'$.type') IN (SELECT value FROM json_each(?4)) ORDER BY seq`,
          )
          .all(session, from, to, JSON.stringify(types)) as { value: string }[]
      ).map(({ value }) => JSON.parse(value) as Event),
  };
}
