import type { Clock, DatabasePort, SessionId } from '../contracts';

const open = 0;
const confirmedEnd = 1;
const unknownEnd = 2;

interface Span {
  call_id: string;
  part: number;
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
    this.insert(session, call, 0, now);
  }

  private insert(session: SessionId, call: string, part: number, now: number): void {
    this.db
      .query('INSERT INTO conversation_calls VALUES (?,?,?,?,?,?)')
      .run(session, call, part, now, now, open);
    this.attached.set(session, call);
  }

  resume(session: SessionId, call: string, now: number): void {
    this.observe(session, call, now);
    this.attached.set(session, call);
  }

  /** The caller has already verified the resume token. Keep the missing interval visible. */
  recover(session: SessionId, now: number) {
    return this.db.transaction(() => {
      const previous = this.db
        .query('SELECT * FROM conversation_calls WHERE session_id=? ORDER BY rowid DESC LIMIT 1')
        .get(session) as Span | null;
      if (!previous || previous.ended !== open || this.attached.has(session)) return;
      const id = previous.call_id;
      const parts = this.db
        .query(
          'SELECT * FROM conversation_calls WHERE session_id=? AND call_id=? ORDER BY started_ms,seen_ms',
        )
        .all(session, id) as Span[];
      const { durationMs } = sumSpans(parts, undefined, now);
      this.finish(session, id, now);
      this.insert(session, id, previous.part + 1, now);
      return { id, durationMs };
    });
  }

  observe(session: SessionId, call: string, now: number): void {
    this.db
      .query(
        'UPDATE conversation_calls SET seen_ms=max(seen_ms,?) WHERE session_id=? AND call_id=? AND ended=?',
      )
      .run(now, session, call, open);
  }

  away(session: SessionId, call: string, now: number): void {
    if (this.attached.get(session) !== call) return;
    this.observe(session, call, now);
    this.attached.delete(session);
  }

  finish(session: SessionId, call: string, now: number): void {
    const attached = this.attached.get(session) === call;
    if (attached) this.observe(session, call, now);
    this.db
      .query('UPDATE conversation_calls SET ended=? WHERE session_id=? AND call_id=? AND ended=?')
      .run(attached ? confirmedEnd : unknownEnd, session, call, open);
    if (attached) this.attached.delete(session);
  }

  /** When the call began, also across later connections of it. */
  startedAt(session: SessionId, call: string): string | undefined {
    const { started } = this.db
      .query(
        'SELECT min(started_ms) AS started FROM conversation_calls WHERE session_id=? AND call_id=?',
      )
      .get(session, call) as { started: number | null };
    return started === null ? undefined : new Date(started).toISOString();
  }

  /** A call is open until it ends, also while its client is away. */
  running(session: SessionId): boolean {
    return Boolean(
      this.db
        .query('SELECT 1 FROM conversation_calls WHERE session_id=? AND ended=?')
        .get(session, open),
    );
  }

  total(session: SessionId) {
    const active = this.attached.get(session);
    const now = Date.parse(this.clock.now());
    const spans = this.db
      .query('SELECT * FROM conversation_calls WHERE session_id=? ORDER BY started_ms,seen_ms')
      .all(session) as Span[];
    const { durationMs, complete } = sumSpans(spans, active, now);
    const pruned = this.db
      .query('SELECT 1 FROM conversation_call_gaps WHERE session_id=?')
      .get(session);
    return { durationMs, complete: complete && !pruned, active: active !== undefined };
  }
}

function sumSpans(spans: Span[], active: string | undefined, now: number) {
  let durationMs = 0;
  let through = -Infinity;
  let complete = true;
  for (const span of spans) {
    const current = span.call_id === active && span.ended === open;
    const end = current ? Math.max(now, span.seen_ms) : span.seen_ms;
    durationMs += Math.max(0, end - Math.max(through, span.started_ms));
    through = Math.max(through, end);
    complete &&= current || span.ended === confirmedEnd;
  }
  return { durationMs, complete };
}
