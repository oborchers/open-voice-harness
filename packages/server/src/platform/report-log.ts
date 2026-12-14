import { Database } from 'bun:sqlite';
import type { Event } from '@ovh/core/contracts';

/** Read recorded events without initializing or writing runtime state. */
export function readReportLog(path: string, folder: string, sessionId?: string): Event[] {
  const db = new Database(path, { readonly: true, strict: true });
  try {
    const row = sessionId
      ? db.query('SELECT id FROM sessions WHERE id=?').get(sessionId)
      : (activeCall(db) ??
        db
          .query('SELECT id FROM sessions WHERE folder=? ORDER BY rowid DESC LIMIT 1')
          .get(folder) ??
        db.query('SELECT id FROM sessions ORDER BY rowid DESC LIMIT 1').get());
    if (!row) throw new Error('Session not found');
    const id = (row as { id: string }).id;
    return (
      db.query('SELECT value FROM events WHERE session_id=? ORDER BY seq').all(id) as {
        value: string;
      }[]
    ).map((r) => JSON.parse(r.value) as Event);
  } finally {
    db.close();
  }
}

function activeCall(db: Database): { id: string } | null {
  // Only an unfinished call from the latest server run can take precedence.
  return db
    .query(
      `
    SELECT start.session_id AS id FROM events start
    WHERE json_extract(start.value,'$.type')='call.started'
      AND start.seq > coalesce((
        SELECT max(seq) FROM events
        WHERE json_extract(value,'$.type') IN ('server.started','server.stopped')
      ),0)
      AND NOT EXISTS (
        SELECT 1 FROM events ended WHERE ended.session_id=start.session_id
          AND json_extract(ended.value,'$.type')='voice.finished' AND ended.seq>start.seq
      )
    ORDER BY start.seq DESC LIMIT 1
  `,
    )
    .get() as { id: string } | null;
}
