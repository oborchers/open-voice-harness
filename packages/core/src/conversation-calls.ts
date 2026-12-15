import type { Clock, DatabasePort, SessionId } from './contracts';

interface Span {
  call_id: string;
  started_ms: number;
  seen_ms: number;
  ended: number;
}

/** Call time outlives the diagnostic log. Only the current process can extend an open span. */
export class ConversationCalls {
  private readonly attached = new Map<SessionId, string>();

  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {}

  start(session: SessionId, call: string, now: number): void {
    this.db.query('INSERT INTO conversation_calls VALUES (?,?,?,?,0)').run(session, call, now, now);
    this.attached.set(session, call);
  }

  resume(session: SessionId, call: string, now: number): void {
    this.observe(session, call, now);
    this.attached.set(session, call);
  }

  observe(session: SessionId, call: string, now: number): void {
    this.db
      .query(
        'UPDATE conversation_calls SET seen_ms=max(seen_ms,?) WHERE session_id=? AND call_id=?',
      )
      .run(now, session, call);
  }

  away(session: SessionId, call: string, now: number): void {
    if (this.attached.get(session) !== call) return;
    this.observe(session, call, now);
    this.attached.delete(session);
  }

  finish(session: SessionId, call: string, now: number): void {
    if (this.attached.get(session) !== call) return;
    this.db
      .query(
        'UPDATE conversation_calls SET seen_ms=max(seen_ms,?),ended=1 WHERE session_id=? AND call_id=?',
      )
      .run(now, session, call);
    this.attached.delete(session);
  }

  total(session: SessionId) {
    const active = this.attached.get(session);
    const now = Date.parse(this.clock.now());
    const spans = this.db
      .query('SELECT * FROM conversation_calls WHERE session_id=? ORDER BY started_ms,seen_ms')
      .all(session) as Span[];
    let complete = !this.db
      .query('SELECT 1 FROM conversation_call_gaps WHERE session_id=?')
      .get(session);
    let durationMs = 0;
    let through = -Infinity;
    for (const span of spans) {
      const current = span.call_id === active;
      const end = current ? Math.max(now, span.seen_ms) : span.seen_ms;
      durationMs += Math.max(0, end - Math.max(through, span.started_ms));
      through = Math.max(through, end);
      complete &&= current || span.ended === 1;
    }
    return { durationMs, complete, active: active !== undefined };
  }
}
