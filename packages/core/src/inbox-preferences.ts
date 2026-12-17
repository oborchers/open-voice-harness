import { readMessageData } from './validation';
import type { DatabasePort, InboxReadState, Record } from './contracts';

/** A preference follows the single owner, not a browser or model reader. */
export class InboxPreferences {
  constructor(private readonly db: DatabasePort) {}

  state(id: string, revision: number): InboxReadState {
    const row = this.db
      .query('SELECT state FROM inbox_read_preferences WHERE record_id=? AND revision=?')
      .get(id, revision) as { state: InboxReadState } | null;
    return row?.state ?? 'unread';
  }

  summarize(query: { sql: string; values: (string | number | null)[] }, markRead: boolean): number {
    const { sql, values } = query;
    const unread = `NOT EXISTS (SELECT 1 FROM inbox_read_preferences p
      WHERE p.record_id=items.id AND p.revision=items.revision AND p.state IN ('read','unknown'))`;
    if (!markRead)
      return (
        this.db
          .query(`SELECT count(*) AS total FROM (${sql}) items WHERE ${unread}`)
          .get(...values) as { total: number }
      ).total;
    this.db
      .query(
        `INSERT INTO inbox_read_preferences(record_id,revision,state)
      SELECT id,revision,'read' FROM (${sql}) items
      WHERE NOT EXISTS (SELECT 1 FROM inbox_read_preferences p
        WHERE p.record_id=items.id AND p.revision=items.revision AND p.state='read')
      ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,state=excluded.state`,
      )
      .run(...values);
    return (this.db.query('SELECT changes() AS total').get() as { total: number }).total;
  }

  /** Marks a newer revision read. An existing choice for this or a later revision stays, unknown excepted. */
  markRead(id: string, revision: number): boolean {
    this.db
      .query(
        `INSERT INTO inbox_read_preferences(record_id,revision,state) VALUES(?,?,'read')
        ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,state='read'
        WHERE inbox_read_preferences.revision<excluded.revision
          OR (inbox_read_preferences.revision=excluded.revision AND inbox_read_preferences.state='unknown')`,
      )
      .run(id, revision);
    return (this.db.query('SELECT changes() AS total').get() as { total: number }).total > 0;
  }

  set(id: string, revision: number, state: 'read' | 'unread'): void {
    this.db
      .query(
        `INSERT INTO inbox_read_preferences(record_id,revision,state) VALUES(?,?,?)
        ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,state=excluded.state`,
      )
      .run(id, revision, state);
  }
}

export function inboxSourceChanged(record: Record): boolean {
  return (
    record.id.startsWith('req_') ||
    (record.id.startsWith('msg_') && readMessageData(record.data)?.principal !== 'runtime')
  );
}
