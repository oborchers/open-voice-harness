import type {
  DatabasePort,
  SessionId,
  TypedMessage,
  TypedMessageDelta,
  TypedMessageId,
} from '../contracts';
import { pendingTyped } from '../sqlite-schema';

type Row = { value: string };

/** Durable acceptance is separate from execution. Interrupted effects are never retried. */
export class TypedInputs {
  constructor(private readonly db: DatabasePort) {}
  get(id: TypedMessageId): TypedMessage | undefined {
    const row = this.db.query('SELECT value FROM typed_inputs WHERE id=?').get(id) as Row | null;
    return row ? this.withOutput(row) : undefined;
  }
  private withOutput(row: Row): TypedMessage {
    const message = JSON.parse(row.value) as TypedMessage;
    if (message.state !== 'running') return message;
    const chunks = this.db
      .query('SELECT text FROM typed_output WHERE id=? ORDER BY position')
      .all(message.id) as { text: string }[];
    return chunks.length
      ? { ...message, response: chunks.map(({ text }) => text).join('') }
      : message;
  }
  delta({ id, position, text }: TypedMessageDelta, replace: boolean): void {
    if (replace)
      this.db.query('DELETE FROM typed_output WHERE id=? AND position>=?').run(id, position);
    if (text) this.db.query('INSERT INTO typed_output VALUES(?,?,?)').run(id, position, text);
  }
  put(session: SessionId, value: TypedMessage): void {
    this.db
      .query(
        'INSERT INTO typed_inputs(id,session_id,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      )
      .run(value.id, session, JSON.stringify(value));
    if (value.state !== 'running')
      this.db.query('DELETE FROM typed_output WHERE id=?').run(value.id);
  }
  active(session: SessionId): TypedMessage[] {
    const rows = this.db
      .query(
        `SELECT value FROM typed_inputs INDEXED BY typed_inputs_pending
      WHERE session_id=? AND ${pendingTyped} ORDER BY rowid`,
      )
      .all(session) as Row[];
    return rows.map((row) => this.withOutput(row));
  }
  pending(session: SessionId): boolean {
    return Boolean(
      this.db
        .query(
          `SELECT 1 FROM typed_inputs INDEXED BY typed_inputs_pending
      WHERE session_id=? AND ${pendingTyped} LIMIT 1`,
        )
        .get(session),
    );
  }
  recover(): { session: SessionId; message: TypedMessage }[] {
    return this.db.transaction(() => {
      const rows = this.db
        .query(
          `SELECT session_id,value FROM typed_inputs INDEXED BY typed_inputs_pending
        WHERE ${pendingTyped}`,
        )
        .all() as (Row & { session_id: SessionId })[];
      return rows.map((row) => {
        const message = {
          ...this.withOutput(row),
          state: 'interrupted' as const,
          error: 'Server stopped before completion; submit a new message to continue',
        };
        this.put(row.session_id, message);
        return { session: row.session_id, message };
      });
    });
  }
}
