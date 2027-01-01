import { inboxSourceChanged } from './inbox';
import { Artifacts, type FileKind } from './artifact';
import { removeArtifact } from './artifact-deletion';
import { ConversationTextModels, ConversationTextEfforts } from './conversation';
import { TypedInputs, ConversationMemory } from './conversation';
import type { EventScope } from './event-scope';
import { Kernel } from './kernel';
import { Workspace } from './composition/workspace';
export type { EventScope } from './event-scope';
import { UsageLedger } from './usage';
import { parseId, type RuntimeFailure } from './contracts';
import type {
  Artifact,
  AttachmentId,
  RecallIndex,
  Call,
  Attempt,
  Message,
  Clock,
  DatabasePort,
  Event,
  Identity,
  Record as StateRecord,
  Session,
  SessionId,
  Snapshot,
  TranscriptInput,
  TranscriptEntry,
  ConnectionRequest,
  Digest,
  SecretAudit,
  Task,
  TaskId,
  ToolCallData,
} from './contracts';
import { ApprovalModes, openRequestRecords } from './request';
import { storeViews, type StoreViews } from './store-views';
import { withTaskTopic } from './topics';
import { noticeIsCurrent } from './message';
import { CallConnections, type VoiceClaim } from './call';
import { failedForwards, automaticMessages, automaticRequests, taskNotices } from './sqlite-schema';
import { conversationId } from './backend-contracts';
import { parseRecord } from './validation';
import { AcpOutput, MailboxQueries, TaskQueries, agentTranscript } from './agent-task';
import { Diagnostics } from './diagnostics';
import { RemoteMcpJournal, callTranscript } from './tool-call';
import { snapshotVersions } from './event-versions';
import { ConversationOutcomes } from './inbox';
import { MessageQueries } from './message';

export { Conflict, CursorExpired } from './kernel-errors';
type Row = { value: string };
interface StoreOptions {
  digest: Digest;
  scrub?: { text(value: string): string; data(value: unknown): unknown };
  logFailure?: (failure: RuntimeFailure) => void;
  /** The stored files an artifact may show. Without it a text can show none. */
  fileKind?: FileKind | undefined;
  /** Removes the bytes and the extracted text of a file for good. */
  removeFile?: ((session: SessionId, id: AttachmentId) => void) | undefined;
  /** The word index for recall, built in memory on its first search. */
  recallIndex?: (() => RecallIndex) | undefined;
}

export class Store {
  readonly usage: UsageLedger;
  readonly typed: TypedInputs;
  readonly approvals: ApprovalModes;
  readonly voice: StoreViews['voice'];
  readonly conversation: ConversationMemory;
  readonly conversations: StoreViews['conversations'];
  readonly inbox: StoreViews['inbox'];
  readonly modelHistory: StoreViews['modelHistory'];
  readonly messageRouting: StoreViews['messageRouting'];
  readonly toolCallQueries: StoreViews['toolCallQueries'];
  readonly textModels: ConversationTextModels;
  readonly textEfforts: ConversationTextEfforts;
  readonly acpOutput: AcpOutput;
  readonly remoteMcp: RemoteMcpJournal;
  readonly outcomes: ConversationOutcomes;
  readonly artifacts: Artifacts;
  readonly workspace: Workspace;
  private readonly removeFile: StoreOptions['removeFile'];
  private readonly messageQueries: MessageQueries;
  private readonly connections: CallConnections;
  private readonly taskQueries: TaskQueries;
  readonly mailbox: MailboxQueries;
  private readonly diagnostics: Diagnostics;
  private readonly kernel: Kernel;
  constructor(
    private readonly db: DatabasePort,
    clock: Clock,
    private readonly ids: Identity,
    options: StoreOptions,
  ) {
    this.removeFile = options.removeFile;
    this.kernel = new Kernel(db, clock, options);
    this.workspace = new Workspace(this.kernel, { db, clock, ids, digest: options.digest });
    this.usage = new UsageLedger(db, clock);
    this.typed = new TypedInputs(db);
    this.approvals = new ApprovalModes(db);
    const views = storeViews(db, clock, options, this.kernel, this);
    this.conversations = views.conversations;
    this.inbox = views.inbox;
    this.modelHistory = views.modelHistory;
    this.messageRouting = views.messageRouting;
    this.toolCallQueries = views.toolCallQueries;
    this.voice = views.voice;
    this.connections = new CallConnections(this.kernel, this.voice);
    this.textModels = new ConversationTextModels(db);
    this.textEfforts = new ConversationTextEfforts(db);
    this.messageQueries = new MessageQueries(db, this.kernel);
    this.conversation = new ConversationMemory(db, clock);
    this.acpOutput = new AcpOutput(db);
    this.taskQueries = new TaskQueries(db, this.kernel);
    this.mailbox = new MailboxQueries(db);
    this.remoteMcp = new RemoteMcpJournal(this, db);
    this.outcomes = new ConversationOutcomes(db);
    this.artifacts = new Artifacts(
      {
        record: (id) => this.record(id),
        matchRecords: (session, predicate) => this.kernel.matchRecords(session, predicate),
        putRecord: (record) => this.workspace.storeArtifact(record, () => this.putRecord(record)),
        transaction: (work) => this.transaction(work),
      },
      clock,
      options.fileKind ?? (() => undefined),
    );
    this.diagnostics = new Diagnostics(this.kernel, clock, options);
  }

  session(id: SessionId): Session {
    return this.kernel.session(id);
  }
  transaction<T>(work: () => T): T {
    return this.kernel.transaction(work);
  }
  resume(folder: string, fresh = false): Session {
    const selected = this.conversations.selected(folder);
    if (selected && !fresh) return this.session(selected);
    return this.create(folder);
  }
  create(folder: string): Session {
    return this.transaction(() => {
      const id = parseId('ses', this.ids.next('ses'));
      const session: Session = {
        id,
        conversationId: conversationId(id),
        folder,
        state: 'created',
        clientGen: 0,
        providerGen: 0,
        backendGen: 0,
        playbackEpoch: 0,
      };
      this.kernel.insertSession(session, folder);
      this.conversations.create(session.id);
      this.conversations.select(folder, session.id);
      this.append(session, 'session.created', 'runtime', [session.id], session);
      return session;
    });
  }
  /** Removes a text or file and its wording for good. Nothing brings it back. */
  deleteArtifact(artifact: Artifact, by: Artifact['data']['changedBy']['kind']): void {
    // The bytes go first. A failure there leaves the artifact, so that delete can be repeated.
    const file = artifact.data.file;
    if (file) this.removeFile?.(artifact.sessionId, file.id);
    this.transaction(() => {
      this.workspace.releaseArtifacts(artifact.sessionId, artifact.id);
      removeArtifact(
        {
          db: this.db,
          kernel: this.kernel,
          conversations: this.conversations,
          acpOutput: this.acpOutput,
          calls: (id) => this.calls(id),
          putRecord: (record) => this.putRecord(record),
          addEntry: (id, entry) => void this.transcript(id, entry),
        },
        artifact,
        by,
      );
    });
  }
  private append(
    session: Session,
    type: string,
    source: string,
    refs: string[],
    data: unknown,
  ): Event {
    return this.kernel.append(session, type, source, refs, data);
  }
  idempotentResult<T>(scope: string, key: string): T | undefined {
    return this.kernel.idempotentResult<T>(scope, key);
  }
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T {
    return this.kernel.mutate(scope, key, fingerprint, work);
  }
  connect(id: SessionId, kind: ConnectionRequest['kind'], source?: 'audio'): Session {
    return this.connections.connect(id, kind, source);
  }
  claimVoice(id: SessionId, expected: number, input: VoiceClaim, digest: Digest) {
    return this.connections.claimVoice(id, expected, input, digest);
  }
  voiceStatus(id: SessionId, state: Session['state']): void {
    this.connections.voiceStatus(id, state);
  }
  accepts(
    id: SessionId,
    generations: Partial<
      Pick<Session, 'clientGen' | 'providerGen' | 'backendGen' | 'playbackEpoch'>
    >,
  ): boolean {
    return this.connections.accepts(id, generations);
  }
  noteRecord(record: StateRecord): void {
    this.transaction(() => this.kernel.noteRecord(record));
  }
  putRecord(record: StateRecord): void {
    this.transaction(() => {
      const { value, prior, session } = this.kernel.putRecord(record);
      const entry =
        'conversationId' in value
          ? agentTranscript(value, prior?.state)
          : callTranscript(value, prior?.state);
      if (entry) this.transcript(value.sessionId, entry);
      if (inboxSourceChanged(value)) this.append(session, 'inbox.changed', 'runtime', [], {});
    });
  }
  calls(id: SessionId): Call[] {
    return this.toolCallQueries.calls(id);
  }
  actionableCalls(id: SessionId): Call[] {
    return this.toolCallQueries.actionableCalls(id);
  }
  openRequests(id: SessionId): Snapshot['requests'] {
    return openRequestRecords(this.kernel, id);
  }
  attentionRecords(id: SessionId): StateRecord[] {
    const rows = this.db
      .query(
        `SELECT rowid,value FROM records INDEXED BY records_queued_messages WHERE session_id=? AND ${automaticMessages}
        UNION SELECT rowid,value FROM records INDEXED BY records_open_requests WHERE session_id=? AND ${automaticRequests}
        UNION SELECT rowid,value FROM records INDEXED BY records_failed_forwards WHERE session_id=? AND ${failedForwards}
        UNION SELECT rowid,value FROM records INDEXED BY records_task_notices WHERE session_id=? AND ${taskNotices}
        ORDER BY rowid`,
      )
      .all(id, id, id, id) as Row[];
    const now = this.voice.now();
    return rows
      .map(({ value }) => parseRecord(JSON.parse(value)))
      .filter((record) => !record.id.startsWith('msg_') || noticeIsCurrent(record as Message, now));
  }
  taskPage(id: SessionId, limit: number, offset: number): { tasks: Task[]; total: number } {
    return this.taskQueries.taskPage(id, limit, offset);
  }
  callByKey(
    id: SessionId,
    input: Pick<ToolCallData, 'taskId' | 'scope' | 'providerCallId'>,
  ): Call | undefined {
    return this.toolCallQueries.callByKey(id, input);
  }
  interruptedCalls(id: SessionId, all: boolean, taskId?: ToolCallData['taskId']): Call[] {
    return this.toolCallQueries.interruptedCalls(id, all, taskId);
  }
  taskCalls(id: SessionId, taskId: ToolCallData['taskId']): Call[] {
    return this.toolCallQueries.taskCalls(id, taskId);
  }
  hasWorkingTasks(id: SessionId): boolean {
    return this.taskQueries.hasWorkingTasks(id);
  }
  openTasks(id: SessionId): Snapshot['tasks'] {
    return this.taskQueries.openTasks(id);
  }
  pendingDelivery(id: SessionId): Attempt[] {
    return this.messageQueries.pendingDelivery(id);
  }
  deliveryAttempts(id: SessionId, messageId: string): Attempt[] {
    return this.messageQueries.deliveryAttempts(id, messageId);
  }
  pendingNotices(id: SessionId): Snapshot['tasks'] {
    return this.taskQueries.pendingNotices(id);
  }
  messages(id: SessionId, selection: 'all' | 'open' | 'queued' = 'all'): Message[] {
    return this.messageQueries.messages(id, selection);
  }
  keyedNotices(id: SessionId, key: string, principal: string, taskId?: TaskId): Message[] {
    return this.messageQueries.keyedNotices(id, key, principal, taskId);
  }
  hasAnnouncement(id: SessionId, origin: string, text: string): boolean {
    return this.messageQueries.hasAnnouncement(id, origin, text);
  }
  hostedOnce(id: SessionId, resultId: string, work: () => void): void {
    this.toolCallQueries.hostedOnce(id, resultId, work);
  }
  external(id: SessionId, data: unknown): void {
    this.transaction(() => this.append(this.session(id), 'external.input', 'runtime', [id], data));
  }
  callerWords(id: SessionId) {
    return this.conversations.callerWords(id);
  }
  transcript(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined {
    return this.transaction(() => {
      const session = this.session(id);
      const opening = input.role === 'user' ? this.conversations.openingTitle(id) : undefined;
      const entry = this.conversations.append(id, input);
      if (!entry) return;
      if (input.role !== 'agent') {
        this.voice.checkpoint(id);
        this.conversation.append(id, input.role, input.text);
      }
      this.append(session, 'conversation.transcript', 'runtime', [id], withTaskTopic(this, entry));
      if (opening !== undefined && opening !== this.conversations.openingTitle(id))
        this.append(session, 'conversations.changed', 'runtime', [], {});
      if (entry.toolEvent?.kind === 'agent_result' || entry.toolEvent?.kind === 'task_reply')
        this.append(session, 'inbox.changed', 'runtime', [], {});
      return entry;
    });
  }
  recordEvent(id: SessionId, type: string, data: unknown): void {
    this.transaction(() => this.append(this.session(id), type, 'audio', [id], data));
  }
  runtimeFailure(id: SessionId, failure: RuntimeFailure): void {
    this.diagnostics.runtimeFailure(id, failure);
  }
  browserDiagnostics(batch: import('./contracts').BrowserDiagnosticBatch): number {
    return this.diagnostics.browserDiagnostics(batch);
  }
  diagnostic(
    id: SessionId,
    type: string,
    data: Record<string, unknown>,
    field: string,
    text: string,
  ): void {
    this.diagnostics.diagnostic(id, type, data, field, text);
  }
  auditSecret(id: SessionId, data: SecretAudit): void {
    this.diagnostics.auditSecret(id, data);
  }
  watermark(): number {
    return this.kernel.watermark();
  }
  record(id: string): StateRecord | undefined {
    return this.kernel.record(id);
  }
  records(id: SessionId): StateRecord[] {
    return this.kernel.records(id);
  }
  snapshot(id: SessionId, includeTyped = false): Snapshot {
    const now = this.voice.now();
    const artifact = () => this.artifacts.current(id);
    return this.db.transaction(() => ({
      session: this.session(id),
      ...(artifact() ? { artifact: artifact()! } : {}),
      tasks: this.openTasks(id),
      requests: this.openRequests(id),
      messages: this.messages(id, 'queued').filter((message) => noticeIsCurrent(message, now)),
      ...(includeTyped
        ? { typed: this.typed.active(id), activeVoiceTools: this.toolCallQueries.activeTools(id) }
        : {}),
      watermark: this.watermark(),
      ...snapshotVersions(this.db, id),
    }));
  }
  eventCount(id: SessionId, type: string): number {
    return this.kernel.eventCount(id, type);
  }
  validateCursor(after: number): void {
    this.kernel.validateCursor(after);
  }
  replayExceeds(after: number, limit: number, sessionId?: SessionId, scope?: EventScope): boolean {
    return this.kernel.replayExceeds(after, limit, sessionId, scope);
  }
  events(
    after: number,
    limit = Number.MAX_SAFE_INTEGER,
    sessionId?: SessionId,
    scope?: EventScope,
  ): Event[] {
    return this.kernel.events(after, limit, sessionId, scope);
  }
  prune(limit = 512): boolean {
    return this.kernel.prune(limit);
  }
  subscribe(listener: (event: Event) => void): () => void {
    return this.kernel.subscribe(listener);
  }
  close(): void {
    this.kernel.clearListeners();
    this.conversations.stopRecordings();
    this.usage.close();
    this.kernel.close();
  }
}
