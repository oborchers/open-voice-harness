import { conversationId } from './backend-contracts';
import { parseId } from './contracts';
import type {
  Clock,
  Conversation,
  ConversationId,
  ConversationPage,
  ConversationView,
  DatabasePort,
  SessionId,
  TranscriptEntry,
  TranscriptInput,
} from './contracts';
import { parseTranscriptInput } from './validation';

export class ConversationMissing extends Error {}
interface Metadata {
  session_id: SessionId;
  title: string;
  created_at: string;
  activity_at: string;
}
interface Row {
  sequence: number;
  value: string;
}
export interface LiveRecordingCheckpoint {
  id: string;
  signature: string;
  overrides: string[];
  contextTokens: number;
  through: number;
  missing: { sequence: number; prefix?: number }[];
  finalizedAt: number;
}

interface PendingRecording {
  result: Promise<LiveRecordingCheckpoint | undefined>;
  settle(value?: LiveRecordingCheckpoint): void;
}
/** One durable session is one conversation, independent of call/provider generations. */
export class Conversations {
  private readonly recordings = new Map<SessionId, PendingRecording>();
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {}
  create(id: SessionId): void {
    const time = this.clock.now();
    this.db
      .query('INSERT INTO conversations(session_id,title,created_at,activity_at) VALUES(?,?,?,?)')
      .run(id, '', time, time);
  }
  selected(folder: string): SessionId | undefined {
    return (
      this.db.query('SELECT session_id FROM selected_conversations WHERE folder=?').get(folder) as {
        session_id: SessionId;
      } | null
    )?.session_id;
  }
  select(folder: string, id: SessionId): void {
    this.get(folder, conversationId(id));
    this.db
      .query(
        'INSERT INTO selected_conversations VALUES(?,?) ON CONFLICT(folder) DO UPDATE SET session_id=excluded.session_id',
      )
      .run(folder, id);
  }
  get(folder: string, id: ConversationId): Conversation {
    const sessionId = parseId('ses', id.replace(/^conv_/, 'ses_'));
    const row = this.db
      .query(
        'SELECT c.* FROM conversations c JOIN sessions s ON s.id=c.session_id WHERE c.session_id=? AND s.folder=?',
      )
      .get(sessionId, folder) as Metadata | null;
    if (!row) throw new ConversationMissing('Conversation not found');
    return this.metadata(row);
  }
  private metadata(row: Metadata): Conversation {
    return {
      id: conversationId(row.session_id),
      sessionId: row.session_id,
      title: row.title.replace(/\s+/gu, ' ').trim() || 'New conversation',
      createdAt: row.created_at,
      lastActivityAt: row.activity_at,
    };
  }
  list(folder: string, limit: number, cursor = Number.MAX_SAFE_INTEGER): ConversationPage {
    const rows = this.db
      .query(
        'SELECT c.* FROM conversations c JOIN sessions s ON s.id=c.session_id WHERE s.folder=? AND c.ordinal<? ORDER BY c.ordinal DESC LIMIT ?',
      )
      .all(folder, cursor, limit + 1) as (Metadata & { ordinal: number })[];
    return {
      conversations: rows.slice(0, limit).map((row) => this.metadata(row)),
      selectedId: conversationId(this.selected(folder)!),
      ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.ordinal } : {}),
    };
  }
  page(folder: string, id: ConversationId, limit: number, cursor = 0): ConversationView {
    const conversation = this.get(folder, id);
    const rows = this.rows(conversation.sessionId, cursor, limit + 1);
    return {
      conversation,
      entries: rows.slice(0, limit),
      ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.sequence } : {}),
    };
  }
  private rows(id: SessionId, cursor: number, limit: number): TranscriptEntry[] {
    return (
      this.db
        .query(
          'SELECT sequence,value FROM transcript WHERE session_id=? AND sequence>? ORDER BY sequence LIMIT ?',
        )
        .all(id, cursor, limit) as Row[]
    ).map((row) => ({ ...(JSON.parse(row.value) as TranscriptEntry), sequence: row.sequence }));
  }
  history(id: SessionId): TranscriptEntry[] {
    return this.rows(id, 0, Number.MAX_SAFE_INTEGER);
  }
  recording(
    id: SessionId,
  ): LiveRecordingCheckpoint | Promise<LiveRecordingCheckpoint | undefined> | undefined {
    const pending = this.recordings.get(id);
    if (pending) return pending.result;
    const row = this.db
      .query('SELECT value FROM live_recordings WHERE session_id=?')
      .get(id) as Row | null;
    return row ? (JSON.parse(row.value) as LiveRecordingCheckpoint) : undefined;
  }
  beginRecording(id: SessionId): (value?: () => LiveRecordingCheckpoint) => void {
    this.discardRecording(id);
    let settle!: PendingRecording['settle'];
    const result = new Promise<LiveRecordingCheckpoint | undefined>((resolve) => {
      settle = resolve;
    });
    const pending = { result, settle };
    this.recordings.set(id, pending);
    return (value) => {
      if (this.recordings.get(id) !== pending) return;
      this.recordings.delete(id);
      const checkpoint = value?.();
      if (checkpoint)
        this.db
          .query('INSERT INTO live_recordings VALUES(?,?)')
          .run(id, JSON.stringify(checkpoint));
      settle(checkpoint);
    };
  }
  discardRecording(id: SessionId): void {
    this.recordings.get(id)?.settle();
    this.recordings.delete(id);
    this.db.query('DELETE FROM live_recordings WHERE session_id=?').run(id);
  }
  stopRecordings(): void {
    for (const pending of this.recordings.values()) pending.settle();
    this.recordings.clear();
  }
  append(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined {
    parseTranscriptInput(input);
    if (!input.text && !input.attachments?.length) return;
    const time = this.clock.now();
    const entry = { ...input, conversationId: conversationId(id), time };
    const row = this.db
      .query('INSERT INTO transcript(session_id,value) VALUES(?,?) RETURNING sequence')
      .get(id, JSON.stringify(entry)) as { sequence: number };
    this.db
      .query(
        "UPDATE conversations SET activity_at=?,title=CASE WHEN title_open=1 AND ?='user' THEN substr(title||?,1,120) ELSE title END,title_open=CASE WHEN ?!='user' AND title!='' THEN 0 ELSE title_open END WHERE session_id=?",
      )
      .run(time, input.role, input.text, input.role, id);
    return { ...entry, sequence: row.sequence };
  }
  confirmPlayback(id: SessionId, providerGen: number, responseId: string): TranscriptEntry[] {
    const rows = this.db
      .query(
        "SELECT sequence,value FROM transcript WHERE session_id=? AND json_extract(value,'$.providerGen')=? AND json_extract(value,'$.responseId')=? AND json_extract(value,'$.role')='assistant' AND json_extract(value,'$.hearing')='uncertain'",
      )
      .all(id, providerGen, responseId) as Row[];
    return rows.map((row) => {
      const entry = {
        ...(JSON.parse(row.value) as TranscriptEntry),
        sequence: row.sequence,
        hearing: 'heard' as const,
      };
      this.db
        .query('UPDATE transcript SET value=? WHERE session_id=? AND sequence=?')
        .run(JSON.stringify(entry), id, row.sequence);
      return entry;
    });
  }
  taskOwners(folder: string, principal: string): SessionId[] {
    return (
      this.db
        .query(
          `
      SELECT DISTINCT r.session_id FROM records r JOIN sessions s ON s.id=r.session_id
      WHERE s.folder=? AND (
        (substr(r.id,1,5)='task_' AND json_extract(r.value,'$.data.principal')=?
          AND json_extract(r.value,'$.state') IN ('queued','accepted','starting','running','waiting_input','cancel_requested','unknown'))
        OR (substr(r.id,1,4)='req_' AND json_extract(r.value,'$.state')='open' AND (
          EXISTS (SELECT 1 FROM records t WHERE t.id=json_extract(r.value,'$.data.input.taskId')
            AND t.session_id=r.session_id AND substr(t.id,1,5)='task_' AND json_extract(t.value,'$.data.principal')=?)
          OR EXISTS (SELECT 1 FROM records m WHERE m.id=json_extract(r.value,'$.data.input.details.messageId')
            AND m.session_id=r.session_id AND substr(m.id,1,4)='msg_' AND json_extract(m.value,'$.data.type')='ask'
            AND json_extract(m.value,'$.data.requestId')=r.id AND json_extract(m.value,'$.data.principal')=?)
        ))
      )`,
        )
        .all(folder, principal, principal, principal) as { session_id: SessionId }[]
    ).map((row) => row.session_id);
  }
  remove(id: SessionId): void {
    this.discardRecording(id);
    this.db
      .query(
        'DELETE FROM idempotency WHERE EXISTS (SELECT 1 FROM records WHERE session_id=? AND instr(idempotency.result,records.id)>0)',
      )
      .run(id);
    for (const table of [
      'selected_conversations',
      'transcript',
      'typed_inputs',
      'conversation_entries',
      'conversation_memory',
      'voice_state',
      'records',
      'events',
      'conversations',
    ])
      this.db.query(`DELETE FROM ${table} WHERE session_id=?`).run(id);
    this.db
      .query(
        `
      DELETE FROM idempotency
      WHERE scope=? OR scope GLOB ? OR scope GLOB ? OR scope GLOB ?
        OR instr(result,?)>0 OR instr(result,?)>0`,
      )
      .run(
        `agent:${id}`,
        `*:agent-event:${id}`,
        `*:typed:${id}`,
        `*:upload:${id}`,
        id,
        conversationId(id),
      );
    this.db.query('DELETE FROM sessions WHERE id=?').run(id);
  }
}
