import type { DatabasePort, SessionId } from './contracts';

/** Sequence of the latest event of a type in one session, 0 when none is retained. */
function latestEvent(db: DatabasePort, id: SessionId, type: string): number {
  return (
    db
      .query(
        "SELECT coalesce(max(seq),0) AS seq FROM events INDEXED BY events_session_type WHERE session_id=? AND json_extract(value,'$.type')=?",
      )
      .get(id, type) as { seq: number }
  ).seq;
}

/** Versions a browser compares with its last confirmed state after a new event stream. */
export function snapshotVersions(db: DatabasePort, id: SessionId) {
  const inbox = db
    .query(
      `SELECT coalesce(max(seq),0) AS seq FROM events INDEXED BY events_type_seq
       WHERE json_extract(value,'$.type')='inbox.changed'
         AND EXISTS (SELECT 1 FROM sessions WHERE sessions.id=events.session_id
           AND folder=(SELECT folder FROM sessions WHERE id=?))`,
    )
    .get(id) as { seq: number };
  return {
    inboxVersion: inbox.seq,
    historyVersion: latestEvent(db, id, 'conversation.transcript'),
  };
}

export function eventCount(db: DatabasePort, id: SessionId, type: string): number {
  return (
    db
      .query(
        "SELECT count(*) AS count FROM events INDEXED BY events_session_type WHERE session_id=? AND json_extract(value,'$.type')=?",
      )
      .get(id, type) as { count: number }
  ).count;
}
