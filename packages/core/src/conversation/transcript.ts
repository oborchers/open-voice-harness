import { conversationId } from '../backend-contracts';
import type {
  AttachmentId,
  Clock,
  DatabasePort,
  SessionId,
  TranscriptEntry,
  TranscriptProofEntry,
  PendingTranscriptProof,
  TranscriptVerification,
  TranscriptInput,
  TypedMessageId,
  VerifiedTranscriptEntry,
} from '../contracts';
import { transcriptVerificationLimit } from '../contracts';
import { parseTranscriptInput } from '../validation';

export class ConversationMissing extends Error {}
interface Row {
  sequence: number;
  value: string;
}
const transcriptReference = `CAST(sequence AS TEXT) AS id,sequence,json_extract(value,'$.time') AS time`;
const modelTranscript = "json_extract(value,'$.role')='assistant'";
const inlineTextBytes = 4096;

export interface TranscriptWindow {
  start?: { sequence: number; time: string } | undefined;
  through?: number;
  typedOnly?: boolean;
  response?: { providerGen: number; responseId?: string; toolRoundId?: string };
}
function reference({ id, sequence }: TranscriptProofEntry) {
  return { id, sequence };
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
  userTranscript(id: SessionId, options: TranscriptWindow): PendingTranscriptProof {
    const { start, through = Number.MAX_SAFE_INTEGER, typedOnly } = options;
    const requestedAt = this.clock.now();
    const firstSequence = start?.sequence ?? 0;
    const previous = this.previousModelContribution(id, firstSequence, through, options.response);
    const boundary = previous ?? start;
    const entries = this.db
      .query(
        `SELECT ${transcriptReference},json_extract(value,'$.text') AS text FROM transcript
         WHERE session_id=? AND sequence>? AND sequence<=? AND json_extract(value,'$.role')='user'
         AND json_extract(value,'$.origin') IN ('typed',?) AND json_extract(value,'$.time')<=?
         AND json_extract(value,'$.text')<>''
         ORDER BY sequence`,
      )
      .all(
        id,
        boundary?.sequence ?? firstSequence,
        through,
        typedOnly ? 'typed' : 'voice',
        requestedAt,
      ) as TranscriptProofEntry[];
    const proof = {
      sessionId: id,
      since: boundary?.time ?? this.createdAt(id),
      sinceSequence: previous?.sequence ?? null,
      requestedAt,
    };
    const first = entries[0];
    if (
      first &&
      (entries.length > transcriptVerificationLimit ||
        entries.some(({ text }) => new TextEncoder().encode(text).length > inlineTextBytes))
    )
      return {
        ...proof,
        entries: [],
        overflow: true,
        none: false,
        references: [reference(first), ...entries.slice(1).map(reference)],
      };
    return {
      ...proof,
      entries,
      none: entries.length === 0,
    };
  }
  private previousModelContribution(
    id: SessionId,
    after: number,
    through: number,
    response: TranscriptWindow['response'],
  ): { sequence: number; time: string } | null {
    const responseIds = [response?.responseId, response?.toolRoundId].filter(Boolean);
    return this.db
      .query(
        `SELECT sequence,json_extract(value,'$.time') AS time FROM transcript
         WHERE session_id=? AND sequence>? AND sequence<=? AND ${modelTranscript}
         AND NOT (json_extract(value,'$.providerGen') IS ?
          AND coalesce(json_extract(value,'$.responseId'),'') IN (SELECT value FROM json_each(?)))
         ORDER BY sequence DESC LIMIT 1`,
      )
      .get(id, after, through, response?.providerGen ?? null, JSON.stringify(responseIds)) as {
      sequence: number;
      time: string;
    } | null;
  }
  private createdAt(id: SessionId): string {
    const result = this.db
      .query('SELECT created_at FROM conversations WHERE session_id=?')
      .get(id) as { created_at: string };
    return result.created_at;
  }
  verifyTranscript(folder: string, id: SessionId, sequences: number[]): TranscriptVerification {
    if (!this.db.query('SELECT 1 FROM sessions WHERE id=? AND folder=?').get(id, folder))
      throw new ConversationMissing('Conversation not found');
    const rows = this.db
      .query(
        `SELECT id,sequence,time,role,
         CASE WHEN role IN ('user','typed') THEN json_extract(value,'$.text') END AS text
         FROM (SELECT ${transcriptReference}, value, CASE json_extract(value,'$.role')
          WHEN 'user' THEN CASE json_extract(value,'$.origin')
            WHEN 'voice' THEN 'user' WHEN 'typed' THEN 'typed' ELSE 'agent' END
          WHEN 'assistant' THEN 'assistant' ELSE 'agent' END AS role
         FROM transcript WHERE session_id=? AND sequence IN (SELECT value FROM json_each(?)))
         ORDER BY sequence`,
      )
      .all(id, JSON.stringify(sequences)) as (Omit<VerifiedTranscriptEntry, 'text'> & {
      text: string | null;
    })[];
    const entries = rows.map(({ id, sequence, time, role, text }) => ({
      id,
      sequence,
      time,
      role,
      ...(text === null ? {} : { text }),
    }));
    return { entries };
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
