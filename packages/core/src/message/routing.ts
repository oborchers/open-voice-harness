import type { DatabasePort, SessionId } from '../contracts';

/** Queries for routing authenticated senders to their existing work. */
export class MessageRouting {
  constructor(private readonly db: DatabasePort) {}
  hasOwner(session: SessionId, principal: string, requester: string): boolean {
    return Boolean(
      this.db
        .query(
          `
      SELECT 1 FROM records WHERE session_id=? AND (
        (kind='msg' AND json_extract(value,'$.data.principal')=?) OR
        (kind='task' AND json_extract(value,'$.data.requester')=?)
      ) LIMIT 1
    `,
        )
        .get(session, principal, requester),
    );
  }
  taskOwners(folder: string, principal: string, backend = principal): SessionId[] {
    const requester = principal.startsWith('token:') ? principal.slice(6) : principal;
    const taskOwner = (row: 'r' | 't') => `(
      json_extract(${row}.value,'$.data.requester')=? OR
      (json_extract(${row}.value,'$.data.requester') IS NULL AND
       json_extract(${row}.value,'$.data.principal')=?)
    )`;
    const rows = this.db
      .query(
        `
      SELECT DISTINCT r.session_id FROM records r JOIN sessions s ON s.id=r.session_id
      WHERE s.folder=? AND (
        (r.kind='task' AND ${taskOwner('r')}
          AND r.state IN ('queued','accepted','starting','running','waiting_input','cancel_requested','unknown'))
        OR (r.kind='req' AND r.state='open' AND (
          EXISTS (SELECT 1 FROM records t WHERE t.id=json_extract(r.value,'$.data.input.taskId')
            AND t.session_id=r.session_id AND t.kind='task' AND ${taskOwner('t')})
          OR EXISTS (SELECT 1 FROM records m WHERE m.id=json_extract(r.value,'$.data.input.details.messageId')
            AND m.session_id=r.session_id AND m.kind='msg' AND json_extract(m.value,'$.data.type')='ask'
            AND json_extract(m.value,'$.data.requestId')=r.id AND json_extract(m.value,'$.data.principal')=?)
        ))
      )
    `,
      )
      .all(folder, requester, backend, requester, backend, principal) as {
      session_id: SessionId;
    }[];
    return rows.map((row) => row.session_id);
  }
}
