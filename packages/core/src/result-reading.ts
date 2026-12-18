import type {
  CallId,
  Clock,
  DatabasePort,
  MessageId,
  SessionId,
  TaskId,
  TranscriptEntry,
} from './contracts';
import { outcomes } from './inbox-queries';
import type { InboxPreferences } from './inbox-preferences';

type Row = { sequence: number; value: string };

/**
 * A result counts as read once it reached Oliver: the spoken answer began or a typed
 * answer appeared. A bare retrieval for context does not. A later revision starts unread.
 * Reading answers no question and grants no approval.
 */
export class ResultReading {
  /** Per call: whether the browser plays sound, and when it last stopped doing so. */
  private readonly sound = new Map<SessionId, { off: boolean; until: string | undefined }>();

  constructor(
    private readonly db: DatabasePort,
    private readonly preferences: InboxPreferences,
    private readonly clock: Clock,
  ) {}

  /** The browser reports its sound key. An answer spoken with sound off was not heard. */
  setSound(session: SessionId, off: boolean): void {
    const was = this.sound.get(session);
    if (!was && !off) return;
    const until = was?.off && !off ? this.clock.now() : was?.until;
    this.sound.set(session, { off, until });
  }

  /** The time of the clock that orders sound changes against turns and delivery attempts. */
  now(): string {
    return this.clock.now();
  }

  /** A new connection starts with sound on. */
  resetSound(session: SessionId): void {
    this.sound.delete(session);
  }

  /** Sound was off at any time since `since`, so speech in that span may not have been heard. */
  silencedSince(session: SessionId, since: string): boolean {
    const state = this.sound.get(session);
    return (
      state !== undefined && (state.off || (state.until !== undefined && state.until >= since))
    );
  }

  /** True when the assistant began a spoken answer in this session at or after `since`. */
  spokeSince(session: SessionId, since: string): boolean {
    const row = this.db
      .query(
        `SELECT json_extract(value,'$.time') AS time FROM transcript
        WHERE session_id=? AND json_extract(value,'$.role')='assistant'
          AND json_extract(value,'$.origin')='voice' ORDER BY sequence DESC LIMIT 1`,
      )
      .get(session) as { time: string } | null;
    return row !== null && row.time >= since;
  }

  /** The current revision of a task result is its latest outcome entry. */
  markRead(session: SessionId, task: TaskId): boolean {
    const row = this.db
      .query(
        `SELECT max(t.sequence) AS revision FROM transcript t INDEXED BY transcript_inbox_outcomes
        WHERE t.session_id=? AND json_extract(t.value,'$.taskId')=? AND (${outcomes})`,
      )
      .get(session, task) as { revision: number | null } | null;
    return row?.revision ? this.preferences.markRead(task, row.revision) : false;
  }

  /** A tool call can publish several updates. Only mark the outcome linked to this message. */
  markToolReplyRead(session: SessionId, call: CallId, message: MessageId): boolean {
    const row = this.db
      .query(
        `SELECT max(t.sequence) AS revision FROM transcript t INDEXED BY transcript_inbox_outcomes
        JOIN records r ON r.id=? AND r.session_id=t.session_id
        WHERE t.session_id=? AND json_extract(t.value,'$.toolEvent.callId')=r.id
          AND json_extract(t.value,'$.messageId')=? AND (${outcomes})`,
      )
      .get(call, session, message) as { revision: number | null } | null;
    return row?.revision ? this.preferences.markRead(call, row.revision) : false;
  }

  /** Outcome entries add an inbox row. An assistant answer may mark one read. */
  changesInbox(session: SessionId, entry: TranscriptEntry): boolean {
    const kind = entry.toolEvent?.kind;
    return kind === 'agent_result' || kind === 'task_reply' || this.afterAssistant(session, entry);
  }

  /**
   * The first assistant entry after a retrieval of agent_result presents that result.
   * Order is the only link, because voice answers carry no response ID. Speech about
   * something else right after the retrieval therefore also counts.
   */
  afterAssistant(session: SessionId, entry: TranscriptEntry): boolean {
    if (entry.role !== 'assistant') return false;
    const last = this.db
      .query(
        "SELECT json_extract(value,'$.role') AS role, json_extract(value,'$.time') AS time FROM transcript WHERE session_id=? AND sequence<? ORDER BY sequence DESC LIMIT 1",
      )
      .get(session, entry.sequence) as { role: string; time: string } | null;
    if (last?.role !== 'agent') return false;
    // The answer began after the retrieval. With sound off it did not reach the person.
    if (entry.origin === 'voice' && this.silencedSince(session, last.time)) return false;
    return this.markAll(session, this.retrievals(session, entry.sequence));
  }

  /** Successful agent_result retrievals since the last user or assistant entry. */
  private retrievals(session: SessionId, end: number): Set<TaskId> {
    const tasks = new Set<TaskId>();
    const failed = new Set<string>();
    let before = end;
    for (let page = 0; page < 3; page++) {
      const rows = this.db
        .query(
          'SELECT sequence,value FROM transcript WHERE session_id=? AND sequence<? ORDER BY sequence DESC LIMIT 20',
        )
        .all(session, before) as Row[];
      for (const { sequence, value } of rows) {
        before = sequence;
        const previous = JSON.parse(value) as TranscriptEntry;
        if (previous.role !== 'agent') return tasks;
        const event = previous.toolEvent;
        if (event?.kind === 'tool_result' && event.state !== 'completed' && event.callId)
          failed.add(event.callId);
        const task = retrieved(previous);
        if (task && !failed.has(event?.callId ?? '')) tasks.add(task);
      }
      if (rows.length < 20) break;
    }
    return tasks;
  }

  private markAll(session: SessionId, tasks: Set<TaskId>): boolean {
    let changed = false;
    for (const task of tasks) changed = this.markRead(session, task) || changed;
    return changed;
  }
}

function retrieved(entry: TranscriptEntry): TaskId | undefined {
  const event = entry.toolEvent;
  if (event?.kind !== 'tool_call' || event.tool !== 'agent_result') return;
  try {
    const id = (JSON.parse(event.detail ?? '{}') as { task_id?: unknown }).task_id;
    return typeof id === 'string' && /^task_[A-Z0-9]{26}$/.test(id) ? (id as TaskId) : undefined;
  } catch {
    return undefined;
  }
}
