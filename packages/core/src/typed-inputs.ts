import type { DatabasePort, SessionId, TypedMessage, TypedMessageId } from './contracts';

/** Durable acceptance is separate from execution. Interrupted effects are never retried. */
export class TypedInputs {
  constructor(private readonly db: DatabasePort) {}
  get(id: TypedMessageId): TypedMessage | undefined {
    const row = this.db.query('SELECT value FROM typed_inputs WHERE id=?').get(id) as {
      value: string;
    } | null;
    return row ? (JSON.parse(row.value) as TypedMessage) : undefined;
  }
  put(session: SessionId, value: TypedMessage): void {
    this.db
      .query(
        'INSERT INTO typed_inputs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      )
      .run(value.id, session, JSON.stringify(value));
  }
  pending(session: SessionId): boolean {
    return Boolean(
      this.db
        .query(
          "SELECT 1 FROM typed_inputs WHERE session_id=? AND json_extract(value,'$.state') IN ('queued','running','sent') LIMIT 1",
        )
        .get(session),
    );
  }
  recover(): { session: SessionId; message: TypedMessage }[] {
    const rows = this.db
      .query(
        "UPDATE typed_inputs SET value=json_set(value,'$.state','interrupted','$.error','Server stopped before completion; submit a new message to continue') WHERE json_extract(value,'$.state') IN ('queued','running','sent') RETURNING session_id,value",
      )
      .all() as { session_id: SessionId; value: string }[];
    return rows.map((row) => ({
      session: row.session_id,
      message: JSON.parse(row.value) as TypedMessage,
    }));
  }
}
