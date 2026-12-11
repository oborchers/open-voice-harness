import { Database } from 'bun:sqlite';
import type { Event } from '@ovh/core/contracts';

/** No Store: constructors migrate, recover and prune. Reporting must do none of those. */
export function readReportLog(path: string, folder: string, sessionId?: string): Event[] {
  const db = new Database(path, { readonly: true, strict: true });
  try {
    const row = sessionId
      ? db.query('SELECT id FROM sessions WHERE id=?').get(sessionId)
      : db.query('SELECT id FROM sessions WHERE folder=? ORDER BY rowid DESC LIMIT 1').get(folder);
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
