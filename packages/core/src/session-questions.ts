import type { DatabasePort, MessageId, SessionId } from './contracts';

interface SessionQuestion {
  reference: string;
  sessionId: SessionId;
  sender: string;
  question: string;
  replyId: MessageId | null;
}

/** Durable link between a live tool call and the external session's eventual reply. */
export class SessionQuestions {
  constructor(private readonly db: DatabasePort) {}

  begin(reference: string, sessionId: SessionId, sender: string, question: string): void {
    this.db
      .query('INSERT INTO session_questions(reference,session_id,sender,question) VALUES(?,?,?,?)')
      .run(reference, sessionId, sender, question);
  }

  get(reference: string): SessionQuestion | undefined {
    const row = this.db
      .query(
        'SELECT reference, session_id AS sessionId, sender, question, reply_id AS replyId FROM session_questions WHERE reference=?',
      )
      .get(reference) as SessionQuestion | null;
    return row ?? undefined;
  }

  acknowledge(reference: string, sender: string): void {
    this.db
      .query('UPDATE session_questions SET sender=? WHERE reference=? AND reply_id IS NULL')
      .run(sender, reference);
  }

  reject(reference: string): void {
    this.db
      .query('DELETE FROM session_questions WHERE reference=? AND reply_id IS NULL')
      .run(reference);
  }

  markUnknown(reference: string): void {
    this.db
      .query(
        'UPDATE session_questions SET delivery_unknown=1 WHERE reference=? AND reply_id IS NULL',
      )
      .run(reference);
  }

  answer(reference: string, id: MessageId): void {
    this.db.query('UPDATE session_questions SET reply_id=? WHERE reference=?').run(id, reference);
  }

  open(sessionId: SessionId, offset: number) {
    const size = 10;
    const rows = this.db
      .query(
        `SELECT reference, sender, substr(question,1,240) AS question, delivery_unknown AS unknown
         FROM session_questions
         WHERE session_id=? AND reply_id IS NULL ORDER BY reference LIMIT ? OFFSET ?`,
      )
      .all(sessionId, size + 1, offset) as (Pick<
      SessionQuestion,
      'reference' | 'sender' | 'question'
    > & { unknown: number })[];
    return {
      questions: rows.slice(0, size).map(({ unknown, ...question }) => ({
        ...question,
        ...(unknown ? { delivery: 'unknown' } : {}),
      })),
      nextOffset: rows.length > size ? offset + size : null,
    };
  }
}
