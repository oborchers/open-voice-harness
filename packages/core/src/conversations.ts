import { searchEntryPages, searchHistories, type SearchQuery } from './conversation-search';
import { ConversationFolders } from './conversation-folders';
import { ConversationTitles } from './conversation-titles';
import { ModelHistory, voiceModelVisible } from './model-history';
import { conversationId } from './backend-contracts';
import {
  joinsVoiceContribution,
  parseId,
  transcriptVerificationLimit,
  transcriptTitle,
  voiceContributionId,
  voiceBlockText,
  voiceBlocks,
  voiceOverlapOpen,
} from './contracts';
import type {
  AttachmentId,
  Clock,
  Conversation,
  ConversationId,
  ConversationPage,
  ConversationView,
  DatabasePort,
  Digest,
  SessionId,
  TranscriptEntry,
  TranscriptProofEntry,
  PendingTranscriptProof,
  TranscriptVerification,
  TranscriptInput,
  TypedMessageId,
  VerifiedTranscriptEntry,
} from './contracts';
import { parseTranscriptInput } from './validation';
import { transcriptInputId, transcriptProviderGen, transcriptUserVoice } from './sqlite-schema';

import { InboxRows } from './inbox-rows';

export class ConversationMissing extends Error {}

interface Metadata {
  session_id: SessionId;
  created_at: string;
  activity_at: string;
  title: string;
  folder_id: number | null;
  folder_name: string | null;
  title_state: Conversation['titleSource'] | 'attempted' | null;
}
type OrderedConversation = Metadata & { ordinal: number };
interface Row {
  sequence: number;
  value: string;
}
const conversationRows = `SELECT c.*,f.id AS folder_id,f.name AS folder_name
  FROM conversations c JOIN sessions s ON s.id=c.session_id
  LEFT JOIN conversation_folders f ON f.id=c.conversation_folder_id AND f.working_folder=s.folder`;
const transcriptReference = `CAST(sequence AS TEXT) AS id,sequence,json_extract(value,'$.time') AS time`;
const modelTranscript = "json_extract(value,'$.role')='assistant'";
const inlineTextBytes = 4096;

interface TranscriptWindow {
  start?: { sequence: number; time: string } | undefined;
  through?: number;
  typedOnly?: boolean;
  response?: { providerGen: number; responseId?: string; toolRoundId?: string };
}
function reference({ id, sequence }: TranscriptProofEntry) {
  return { id, sequence };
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
  readonly folders: ConversationFolders;
  readonly titles: ConversationTitles;
  readonly modelHistory: ModelHistory;
  readonly inbox: InboxRows;
  private readonly recordings = new Map<SessionId, PendingRecording>();
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
    digest: Digest,
  ) {
    this.folders = new ConversationFolders(db);
    this.titles = new ConversationTitles(db);
    this.modelHistory = new ModelHistory(db, digest, clock);
    this.inbox = new InboxRows(db);
  }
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
      .query(`${conversationRows} WHERE c.session_id=? AND s.folder=?`)
      .get(sessionId, folder) as Metadata | null;
    if (!row) throw new ConversationMissing('Conversation not found');
    return this.metadata(row);
  }
  private metadata(row: Metadata): Conversation {
    const source =
      row.title_state === 'manual' || row.title_state === 'model' ? row.title_state : undefined;
    return {
      id: conversationId(row.session_id),
      sessionId: row.session_id,
      title: source ? row.title : this.openingTitle(row.session_id) || 'New conversation',
      ...(source ? { titleSource: source } : {}),
      ...(row.folder_id !== null && row.folder_name !== null
        ? { conversationFolder: { id: row.folder_id, name: row.folder_name } }
        : {}),
      createdAt: row.created_at,
      lastActivityAt: row.activity_at,
    };
  }
  unused(id: SessionId): boolean {
    return Boolean(
      this.db
        .query(
          `SELECT 1 FROM conversations WHERE session_id=?1
      AND title_state IS NULL
      AND conversation_folder_id IS NULL
      AND (SELECT json_extract(value,'$.clientGen') FROM sessions WHERE id=?1)=0
      AND NOT EXISTS (SELECT 1 FROM transcript WHERE session_id=?1)
      AND NOT EXISTS (SELECT 1 FROM records WHERE session_id=?1)
      AND NOT EXISTS (SELECT 1 FROM typed_inputs WHERE session_id=?1)`,
        )
        .get(id),
    );
  }
  rename(folder: string, id: ConversationId, title: string): Conversation {
    const conversation = this.get(folder, id);
    this.db
      .query("UPDATE conversations SET title=?,title_state='manual' WHERE session_id=?")
      .run(title, conversation.sessionId);
    return { ...conversation, title, titleSource: 'manual' };
  }
  private openingTitle(id: SessionId): string {
    const row = this.db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=?
        AND json_extract(value,'$.role')='user' AND trim(json_extract(value,'$.text'))!=''
        ORDER BY sequence LIMIT 1`,
      )
      .get(id) as Row | null;
    if (!row) return '';
    const first = { ...(JSON.parse(row.value) as TranscriptEntry), sequence: row.sequence };
    if (first.origin !== 'voice') return transcriptTitle(first.text);
    const contributionId = voiceContributionId(first);
    if (contributionId !== undefined) return this.identifiedTitle(id, first, contributionId);
    return this.legacyVoiceTitle(id, first);
  }

  private identifiedTitle(id: SessionId, first: TranscriptEntry, contributionId: string): string {
    const fragments = this.db.query(`SELECT sequence,json_extract(value,'$.text') AS text
      FROM transcript WHERE session_id=? AND ${transcriptUserVoice}
      AND ${transcriptProviderGen} IS ? AND ${transcriptInputId}=?
      AND sequence>? ORDER BY sequence LIMIT 32`);
    let text = first.text;
    let sequence = first.sequence;
    while (Array.from(transcriptTitle(text)).length < 120) {
      const rows = fragments.all(id, first.providerGen ?? null, contributionId, sequence) as {
        sequence: number;
        text: string;
      }[];
      if (!rows.length) break;
      for (const row of rows) text += row.text;
      sequence = rows.at(-1)!.sequence;
    }
    return transcriptTitle(text);
  }

  private legacyVoiceTitle(id: SessionId, first: TranscriptEntry): string {
    let text = first.text;
    let previous = first;
    let last = first;
    while (Array.from(transcriptTitle(text)).length < 120) {
      const entries = this.rows(id, last.sequence, 32);
      if (!entries.length) break;
      for (const entry of entries) {
        if (joinsVoiceContribution(previous, entry, previous === last)) {
          text += entry.text;
          previous = entry;
        } else if (entry.role === 'user' || !voiceOverlapOpen(previous, entry)) {
          return transcriptTitle(text);
        }
        last = entry;
      }
    }
    return transcriptTitle(text);
  }
  list(
    folder: string,
    limit: number,
    cursor = Number.MAX_SAFE_INTEGER,
    folderId?: number,
  ): ConversationPage {
    if (folderId !== undefined) this.folders.get(folder, folderId);
    const rows = this.ordered(folder, cursor, limit + 1, folderId);
    return {
      conversations: rows.slice(0, limit).map((row) => this.metadata(row)),
      selectedId: conversationId(this.selected(folder)!),
      ...(rows.length > limit ? { nextCursor: rows[limit - 1]!.ordinal } : {}),
    };
  }
  search(folder: string, query: SearchQuery, continueSearch?: () => Promise<boolean>) {
    return searchHistories(this.searchHistory(folder, query.after?.ordinal), query, continueSearch);
  }
  private ordered(
    folder: string,
    before: number,
    limit: number,
    folderId?: number,
  ): OrderedConversation[] {
    const filter = folderId === undefined ? '' : 'AND c.conversation_folder_id=?4';
    return this.db
      .query(
        `${conversationRows}
        WHERE s.folder=?1 AND c.ordinal<?2 ${filter} ORDER BY c.ordinal DESC LIMIT ?3`,
      )
      .all(
        folder,
        before,
        limit,
        ...(folderId === undefined ? [] : [folderId]),
      ) as OrderedConversation[];
  }
  private *searchHistory(folder: string, ordinal?: number) {
    let before = ordinal === undefined ? Number.MAX_SAFE_INTEGER : ordinal + 1;
    for (;;) {
      const rows = this.ordered(folder, before, 32);
      for (const row of rows)
        yield {
          ordinal: row.ordinal,
          conversation: this.metadata(row),
          pages: () =>
            searchEntryPages(this.db, row.session_id, (cursor) =>
              this.rows(row.session_id, cursor, 256),
            ),
          exists: () =>
            Boolean(
              this.db.query('SELECT 1 FROM conversations WHERE session_id=?').get(row.session_id),
            ),
        };
      if (rows.length < 32) return;
      before = rows.at(-1)!.ordinal;
    }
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
  private rows(id: SessionId, cursor: number, limit: number, forVoice = false): TranscriptEntry[] {
    const visible = forVoice ? voiceModelVisible : '';
    return (
      this.db
        .query(
          `SELECT sequence,value FROM transcript WHERE session_id=? AND sequence>? ${visible}
            ORDER BY sequence LIMIT ?`,
        )
        .all(id, cursor, limit) as Row[]
    ).map((row) => ({ ...(JSON.parse(row.value) as TranscriptEntry), sequence: row.sequence }));
  }
  history(id: SessionId): TranscriptEntry[] {
    return this.rows(id, 0, Number.MAX_SAFE_INTEGER);
  }
  voiceHistory(id: SessionId): TranscriptEntry[] {
    return this.rows(id, 0, Number.MAX_SAFE_INTEGER, true);
  }
  lastSequence(id: SessionId): number {
    return (
      this.db
        .query('SELECT coalesce(max(sequence),0) AS sequence FROM transcript WHERE session_id=?')
        .get(id) as { sequence: number }
    ).sequence;
  }
  voiceReply(id: SessionId, sequences: number[]): string | undefined {
    if (!sequences.length) return;
    const rows = this.db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=? AND ${transcriptUserVoice}
        AND sequence IN (SELECT value FROM json_each(?)) ORDER BY sequence`,
      )
      .all(id, JSON.stringify(sequences)) as Row[];
    if (rows.length !== sequences.length) return;
    const fragments = rows.map(({ sequence, value }) => ({
      ...(JSON.parse(value) as TranscriptEntry),
      sequence,
    }));
    const first = fragments[0]!;
    const contribution = voiceContributionId(first);
    if (contribution === undefined) return fragments.length === 1 ? first.text : undefined;
    // The proof window can start at question selection or at an assistant turn.
    // In either case it must not cut off the start of the caller's contribution.
    if (
      this.db
        .query(
          `SELECT 1 FROM transcript WHERE session_id=? AND ${transcriptUserVoice}
        AND ${transcriptProviderGen} IS ? AND ${transcriptInputId}=? AND sequence<? LIMIT 1`,
        )
        .get(id, first.providerGen ?? null, contribution, first.sequence)
    )
      return;
    const block = voiceBlocks(fragments).get(first.sequence);
    if (block?.length === fragments.length) return voiceBlockText(block);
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
  beginRecording(id: SessionId): (value?: () => LiveRecordingCheckpoint | undefined) => void {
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
  remove(id: SessionId): void {
    this.discardRecording(id);
    this.retireExternalRetries(id);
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
      'hosted_results',
      'events',
      'conversations',
    ])
      this.db.query(`DELETE FROM ${table} WHERE session_id=?`).run(id);
    this.db
      .query(
        `
      DELETE FROM idempotency
      WHERE scope=? OR scope=? OR scope GLOB ? OR scope GLOB ? OR scope GLOB ?
        OR instr(result,?)>0 OR instr(result,?)>0`,
      )
      .run(
        `agent:${id}`,
        `delivery:${id}`,
        `*:agent-event:${id}`,
        `*:typed:${id}`,
        `*:upload:${id}`,
        id,
        conversationId(id),
      );
    this.db.query('DELETE FROM sessions WHERE id=?').run(id);
  }

  private retireExternalRetries(id: SessionId): void {
    // Keep only the scoped key. An empty result marks an accepted request whose content was erased.
    this.db
      .query(
        `
      UPDATE idempotency SET fingerprint='', result=''
      WHERE CASE WHEN json_valid(scope) THEN json_extract(scope,'$[1]') END = 'message'
        AND result IN (SELECT json_quote(id) FROM records WHERE session_id=? AND kind='msg')
      OR CASE WHEN json_valid(scope) THEN json_extract(scope,'$[1]') END = 'agent-job'
        AND json_extract(nullif(result,''),'$.taskId') IN (
          SELECT id FROM records WHERE session_id=? AND kind='task'
        )
    `,
      )
      .run(id, id);
  }
}
