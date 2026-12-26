import { readMessageData } from '../validation';
import type { Artifact, DatabasePort, InboxReadFilter, InboxReadState, Record } from '../contracts';

/** The one rule for list pages and counts: a preference counts only for the current content revision. */
export function readPredicate(mode: InboxReadFilter, id: string, revision: string): string {
  const read = `EXISTS (SELECT 1 FROM inbox_read_preferences p
    WHERE p.record_id=${id} AND p.revision=${revision} AND p.state IN ('read','unknown'))`;
  return mode === 'read' ? read : `NOT ${read}`;
}

export function preferenceState(db: DatabasePort, id: string, revision: number): InboxReadState {
  const row = db
    .query('SELECT state FROM inbox_read_preferences WHERE record_id=? AND revision=?')
    .get(id, revision) as { state: InboxReadState } | null;
  return row?.state ?? 'unread';
}

/** A preference follows the single owner, not a browser or model reader. ReadState writes it. */
export class InboxPreferences {
  constructor(private readonly db: DatabasePort) {}

  state(id: string, revision: number): InboxReadState {
    return preferenceState(this.db, id, revision);
  }

  count(query: { sql: string; values: (string | number | null)[] }, mode: InboxReadFilter): number {
    const { sql, values } = query;
    return (
      this.db
        .query(
          `SELECT count(*) AS total FROM (${sql}) items WHERE ${readPredicate(mode, 'items.id', 'items.revision')}`,
        )
        .get(...values) as { total: number }
    ).total;
  }
}

export function inboxSourceChanged(record: Record): boolean {
  return (
    record.id.startsWith('req_') ||
    (record.id.startsWith('art_') && (record as Artifact).data.received !== undefined) ||
    (record.id.startsWith('msg_') && readMessageData(record.data)?.principal !== 'runtime')
  );
}
