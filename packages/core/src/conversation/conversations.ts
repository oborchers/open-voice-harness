import { searchEntryPages, searchHistories, type SearchQuery } from './search';
import { ConversationFolders } from './folders';
import {
  conversationRows,
  describeConversation,
  localConversationTitle,
  listRows,
  type ConversationMetadata,
  type OrderedConversation,
} from './listing';
import { ConversationTitles } from './titles';
import { OpeningTitle } from './opening-title';
import { Transcript, ConversationMissing, transcriptRows } from './transcript';
import { Recordings } from './recordings';
import { conversationId } from '../backend-contracts';
import { parseId } from '../contracts';
import type {
  AttachmentId,
  Clock,
  Conversation,
  ConversationId,
  InboxOrigin,
  ConversationOrganization,
  ConversationPage,
  ConversationView,
  DatabasePort,
  SessionId,
  TranscriptInput,
  TypedMessageId,
} from '../contracts';
import { firstPage, transcriptWindow } from './window';

/** One durable session is one conversation, independent of call/provider generations. */
export class Conversations {
  readonly folders: ConversationFolders;
  readonly titles: ConversationTitles;
  private readonly transcript: Transcript;
  private readonly recordings: Recordings;
  private readonly opening: OpeningTitle;
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {
    this.folders = new ConversationFolders(db);
    this.titles = new ConversationTitles(db);
    this.transcript = new Transcript(db, clock);
    this.recordings = new Recordings(db);
    this.opening = new OpeningTitle(db);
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
    return this.metadata(this.originRow(folder, id));
  }
  /** Local display metadata for the operator, never for another conversation's model. */
  inboxOrigin(folder: string, id: ConversationId): InboxOrigin {
    const row = this.originRow(folder, id);
    const title = localConversationTitle(row, () => this.opening.read(row.session_id));
    return {
      conversationId: id,
      title: title || 'New conversation',
      untitled: !title,
      createdAt: row.created_at,
    };
  }
  private originRow(folder: string, id: ConversationId): ConversationMetadata {
    const sessionId = parseId('ses', id.replace(/^conv_/, 'ses_'));
    const row = this.db
      .query(`${conversationRows} WHERE c.session_id=? AND s.folder=?`)
      .get(sessionId, folder) as ConversationMetadata | null;
    if (!row) throw new ConversationMissing('Conversation not found');
    return row;
  }
  private metadata(row: ConversationMetadata): Conversation {
    return describeConversation(row, () => this.opening.read(row.session_id));
  }
  /** The title the list shows while nobody has named the conversation. */
  openingTitle(id: SessionId): string | undefined {
    const { title_state: state } = this.db
      .query('SELECT title_state FROM conversations WHERE session_id=?')
      .get(id) as Pick<ConversationMetadata, 'title_state'>;
    return state === 'manual' || state === 'model' ? undefined : this.opening.read(id);
  }
  rename(folder: string, id: ConversationId, title: string): Conversation {
    const conversation = this.get(folder, id);
    this.db
      .query("UPDATE conversations SET title=?,title_state='manual' WHERE session_id=?")
      .run(title, conversation.sessionId);
    return { ...conversation, title, titleSource: 'manual' };
  }
  organize(folder: string, id: ConversationId, change: ConversationOrganization): Conversation {
    const { sessionId } = this.get(folder, id);
    this.db
      .query(
        'UPDATE conversations SET pinned=coalesce(?,pinned), archived=coalesce(?,archived) WHERE session_id=?',
      )
      .run(
        change.pinned === undefined ? null : Number(change.pinned),
        change.archived === undefined ? null : Number(change.archived),
        sessionId,
      );
    return this.get(folder, id);
  }
  list(
    folder: string,
    limit: number,
    cursor = Number.MAX_SAFE_INTEGER,
    folderId?: number,
    archived = false,
  ): ConversationPage {
    if (folderId !== undefined) this.folders.get(folder, folderId);
    const { rows, nextCursor } = listRows(this.db, { folder, cursor, limit, folderId, archived });
    return {
      conversations: rows.map((row) => this.metadata(row)),
      selectedId: conversationId(this.selected(folder)!),
      ...(nextCursor === undefined ? {} : { nextCursor }),
    };
  }
  search(folder: string, query: SearchQuery, continueSearch?: () => Promise<boolean>) {
    return searchHistories(this.searchHistory(folder, query.after?.ordinal), query, continueSearch);
  }
  private ordered(folder: string, before: number, limit: number): OrderedConversation[] {
    return this.db
      .query(
        `${conversationRows}
        WHERE s.folder=?1 AND c.ordinal<?2 ORDER BY c.ordinal DESC LIMIT ?3`,
      )
      .all(folder, before, limit) as OrderedConversation[];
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
              transcriptRows(this.db, row.session_id, cursor, 256),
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
  page(folder: string, id: ConversationId, limit: number, read = firstPage): ConversationView {
    const conversation = this.get(folder, id);
    return { conversation, ...transcriptWindow(this.db, conversation.sessionId, limit, read) };
  }
  history(id: SessionId) {
    return this.transcript.history(id);
  }
  since(id: SessionId, sequence: number) {
    return this.transcript.since(id, sequence);
  }
  rewrite(...args: Parameters<Transcript['rewrite']>) {
    return this.transcript.rewrite(...args);
  }
  typedSequence(id: SessionId, message: TypedMessageId) {
    return this.transcript.typedSequence(id, message);
  }
  rememberModelAttachments(id: SessionId, sequence: number, attachments: AttachmentId[]) {
    return this.transcript.rememberModelAttachments(id, sequence, attachments);
  }
  modelAttachmentIds(id: SessionId, before: number) {
    return this.transcript.modelAttachmentIds(id, before);
  }
  forgetModelAttachment(id: SessionId, attachment: AttachmentId) {
    return this.transcript.forgetModelAttachment(id, attachment);
  }
  recording(id: SessionId) {
    return this.recordings.recording(id);
  }
  beginRecording(id: SessionId) {
    return this.recordings.beginRecording(id);
  }
  discardRecording(id: SessionId) {
    return this.recordings.discardRecording(id);
  }
  stopRecordings() {
    return this.recordings.stopRecordings();
  }
  append(id: SessionId, input: TranscriptInput) {
    return this.transcript.append(id, input);
  }
  markHearing(
    id: SessionId,
    providerGen: number,
    responseId: string,
    hearing: 'played' | 'interrupted',
  ) {
    return this.transcript.markHearing(id, providerGen, responseId, hearing);
  }
}

/** Called by composition at the original position in conversation deletion. */
export function removeConversationHistory(db: DatabasePort, id: SessionId): void {
  for (const table of [
    'selected_conversations',
    'transcript',
    'typed_inputs',
    'conversation_entries',
    'conversation_memory',
  ])
    db.query(`DELETE FROM ${table} WHERE session_id=?`).run(id);
}
export function removeConversationMetadata(db: DatabasePort, id: SessionId): void {
  db.query('DELETE FROM conversations WHERE session_id=?').run(id);
}
