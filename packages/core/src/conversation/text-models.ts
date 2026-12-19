import type { DatabasePort, SessionId } from '../contracts';

/** A text choice belongs to the durable conversation, never to its profile or call. */
export class ConversationTextModels {
  constructor(private readonly db: DatabasePort) {}
  get(session: SessionId): string | undefined {
    return (
      this.db
        .query('SELECT model FROM conversation_text_models WHERE session_id=?')
        .get(session) as { model: string } | null
    )?.model;
  }
  set(session: SessionId, model: string | null): void {
    if (model === null) {
      this.db.query('DELETE FROM conversation_text_models WHERE session_id=?').run(session);
      return;
    }
    this.db
      .query(
        'INSERT INTO conversation_text_models VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET model=excluded.model',
      )
      .run(session, model);
  }
}
