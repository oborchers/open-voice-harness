import { conversationId } from '../backend-contracts';
import type {
  AttachmentId,
  Clock,
  DatabasePort,
  SessionId,
  TranscriptEntry,
  TranscriptInput,
  TypedMessageId,
} from '../contracts';
import { parseTranscriptInput } from '../validation';

export class ConversationMissing extends Error {}
interface Row {
  sequence: number;
  value: string;
}

export function transcriptRows(
  db: DatabasePort,
  id: SessionId,
  cursor: number,
  limit: number,
): TranscriptEntry[] {
  return (
    db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=? AND sequence>?
            ORDER BY sequence LIMIT ?`,
      )
      .all(id, cursor, limit) as Row[]
  ).map((row) => ({ ...(JSON.parse(row.value) as TranscriptEntry), sequence: row.sequence }));
}

export class Transcript {
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {}
  history(id: SessionId): TranscriptEntry[] {
    return transcriptRows(this.db, id, 0, Number.MAX_SAFE_INTEGER);
  }
  /** Rows written after the cursor, oldest first. */
  since(id: SessionId, sequence: number): TranscriptEntry[] {
    return transcriptRows(this.db, id, sequence, Number.MAX_SAFE_INTEGER);
  }
  typedSequence(id: SessionId, message: TypedMessageId): number {
    const row = this.db
      .query(
        `SELECT sequence FROM transcript
      WHERE session_id=? AND json_extract(value,'$.role')='user' AND json_extract(value,'$.typedMessageId')=?`,
      )
      .get(id, message) as { sequence: number } | null;
    if (!row) throw new Error('Typed message has no transcript entry');
    return row.sequence;
  }
  rememberModelAttachments(id: SessionId, sequence: number, attachments: AttachmentId[]): void {
    const insert = this.db.query(`INSERT INTO model_attachments VALUES(?,?,?,?)
      ON CONFLICT(session_id,attachment_id) DO NOTHING`);
    for (const [ordinal, attachment] of attachments.entries())
      insert.run(id, attachment, sequence, ordinal);
  }
  forgetModelAttachment(id: SessionId, attachment: AttachmentId): void {
    this.db
      .query('DELETE FROM model_attachments WHERE session_id=? AND attachment_id=?')
      .run(id, attachment);
  }
  modelAttachmentIds(id: SessionId, before: number): AttachmentId[] {
    const rows = this.db
      .query(
        `SELECT attachment_id FROM model_attachments WHERE session_id=? AND first_sequence<?
        ORDER BY first_sequence,ordinal`,
      )
      .all(id, before) as { attachment_id: AttachmentId }[];
    return rows.map(({ attachment_id }) => attachment_id);
  }
  append(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined {
    parseTranscriptInput(input);
    if (!input.text && !input.attachments?.length && !input.toolEvent) return;
    const time = this.clock.now();
    const entry = { ...input, conversationId: conversationId(id), time };
    const row = this.db
      .query(
        'INSERT INTO transcript(session_id,value,model_value) VALUES(?,?,?) RETURNING sequence',
      )
      .get(
        id,
        JSON.stringify(entry),
        JSON.stringify({
          role: input.role,
          text: input.text,
          attachments: input.attachments,
        }),
      ) as { sequence: number };
    this.db.query('UPDATE conversations SET activity_at=? WHERE session_id=?').run(time, id);
    return { ...entry, sequence: row.sequence };
  }
  /** Replaces one stored entry, such as when its content was deleted. */
  rewrite(id: SessionId, entry: TranscriptEntry, model: { role: string; text: string }): void {
    const { sequence, ...value } = entry;
    this.db
      .query('UPDATE transcript SET value=?,model_value=? WHERE session_id=? AND sequence=?')
      .run(JSON.stringify(value), JSON.stringify(model), id, sequence);
  }
  /** Settle what is still unconfirmed for one answer. A settled answer never changes again. */
  markHearing(
    id: SessionId,
    providerGen: number,
    responseId: string,
    hearing: 'played' | 'interrupted',
  ): TranscriptEntry[] {
    const rows = this.db
      .query(
        "SELECT sequence,value FROM transcript WHERE session_id=? AND json_extract(value,'$.providerGen')=? AND json_extract(value,'$.responseId')=? AND json_extract(value,'$.role')='assistant' AND json_extract(value,'$.hearing')='uncertain'",
      )
      .all(id, providerGen, responseId) as Row[];
    return rows.map((row) => {
      const entry = {
        ...(JSON.parse(row.value) as TranscriptEntry),
        sequence: row.sequence,
        hearing,
      };
      this.db
        .query('UPDATE transcript SET value=? WHERE session_id=? AND sequence=?')
        .run(JSON.stringify(entry), id, row.sequence);
      return entry;
    });
  }
}
