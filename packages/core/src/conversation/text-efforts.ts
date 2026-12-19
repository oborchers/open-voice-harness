import type { DatabasePort, SessionId } from '../contracts';

/** A reasoning effort for typed replies belongs to the durable conversation, never to its call. */
export class ConversationTextEfforts {
  constructor(private readonly db: DatabasePort) {}
  get(session: SessionId): string | undefined {
    return (
      this.db
        .query('SELECT effort FROM conversation_text_efforts WHERE session_id=?')
        .get(session) as { effort: string } | null
    )?.effort;
  }
  set(session: SessionId, effort: string | null): void {
    if (effort === null) {
      this.db.query('DELETE FROM conversation_text_efforts WHERE session_id=?').run(session);
      return;
    }
    this.db
      .query(
        'INSERT INTO conversation_text_efforts VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET effort=excluded.effort',
      )
      .run(session, effort);
  }
}
