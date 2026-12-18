import { inboxSourceChanged } from './inbox-preferences';
import { ConversationTextModels } from './conversation-text-models';
import { ConversationTextEfforts } from './conversation-text-efforts';
import type { EventScope } from './event-scope';
import { Kernel } from './kernel';
export type { EventScope } from './event-scope';
import { UsageLedger } from './usage';
import { diagnosticPreview, parseId, type RuntimeFailure } from './contracts';
import type {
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
import { ApprovalModes } from './approval-mode';
import { TypedInputs } from './typed-inputs';
import { Conversations } from './conversations';
import { ConversationMemory } from './conversation-memory';
import { noticeIsCurrent } from './notice-validity';
import { VoiceState, type VoiceClaim } from './voice-state';
import {
  actionableCalls,
  failedForwards,
  noticeReplacementCandidates,
  openMessages,
  openRequests,
  openTasks,
  pendingAttempts,
  deliverableMessages,
  automaticMessages,
  automaticRequests,
  taskNotices,
  taskOrder,
  unfinishedCalls,
  workingTasks,
} from './sqlite-schema';
import { conversationId } from './backend-contracts';
import { parseRecord } from './validation';
import { AcpOutput } from './acp-output';
import { RuntimeFailures } from './runtime-failures';
import { RemoteMcpJournal } from './remote-mcp';
import { agentTranscript, callTranscript } from './tool-transcript';
import { snapshotVersions } from './event-versions';
import { ConversationOutcomes } from './conversation-outcomes';
import { MessageAccess } from './message-access';

import { Conflict } from './kernel-errors';
export { Conflict, CursorExpired } from './kernel-errors';
type Row = { value: string };
interface StoreOptions {
  digest: Digest;
  scrub?: { text(value: string): string; data(value: unknown): unknown };
  logFailure?: (failure: RuntimeFailure) => void;
}

export class Store {
  readonly usage: UsageLedger;
  readonly typed: TypedInputs;
  readonly approvals: ApprovalModes;
  readonly voice: VoiceState;
  readonly conversation: ConversationMemory;
  readonly conversations: Conversations;
  readonly textModels: ConversationTextModels;
  readonly textEfforts: ConversationTextEfforts;
  readonly messageAccess: MessageAccess;
  readonly acpOutput: AcpOutput;
  readonly remoteMcp: RemoteMcpJournal;
  readonly outcomes: ConversationOutcomes;
  private readonly failures: RuntimeFailures;
  private readonly kernel: Kernel;
  constructor(
    private readonly db: DatabasePort,
    clock: Clock,
    private readonly ids: Identity,
    private readonly options: StoreOptions,
  ) {
    this.kernel = new Kernel(db, clock, options);
    this.usage = new UsageLedger(db, clock);
    this.typed = new TypedInputs(db);
    this.approvals = new ApprovalModes(db);
    this.conversations = new Conversations(db, clock, options.digest);
    this.textModels = new ConversationTextModels(db);
    this.textEfforts = new ConversationTextEfforts(db);
    this.messageAccess = new MessageAccess(db);
    this.conversation = new ConversationMemory(db, clock);
    this.voice = new VoiceState(db, clock);
    this.acpOutput = new AcpOutput(db);
    this.remoteMcp = new RemoteMcpJournal(this, db);
    this.outcomes = new ConversationOutcomes(db);
    this.failures = new RuntimeFailures(db, clock, options.logFailure);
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
    return this.transaction(() => {
      const session = this.session(id);
      const field = {
        client: 'clientGen',
        provider: 'providerGen',
        backend: 'backendGen',
        playback: 'playbackEpoch',
      } as const;
      session[field[kind]]++;
      if (kind === 'client') session.state = 'live';
      this.kernel.saveSession(session);
      this.append(session, `connection.${kind}`, source ?? 'runtime', [id], session);
      return session;
    });
  }
  claimVoice(id: SessionId, expected: number, input: VoiceClaim, digest: Digest) {
    return this.transaction(() => {
      if (this.session(id).clientGen !== expected) throw new Conflict('taken_over');
      const recovery = this.voice.claim(id, input, digest);
      if (!recovery) throw new Conflict('resume_unavailable');
      const session = this.connect(id, 'client');
      return { session, ...recovery };
    });
  }
  voiceStatus(id: SessionId, state: Session['state']): void {
    this.transaction(() => {
      const session = this.session(id);
      session.state = state;
      this.kernel.saveSession(session);
      this.append(session, 'session.voice', 'audio', [id], { state });
    });
  }
  accepts(
    id: SessionId,
    generations: Partial<
      Pick<Session, 'clientGen' | 'providerGen' | 'backendGen' | 'playbackEpoch'>
    >,
  ): boolean {
    const session = this.session(id);
    return Object.entries(generations).every(
      ([key, value]) => session[key as keyof Session] === value,
    );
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
    return this.matchRecords<Call>(id, "kind='call'");
  }
  actionableCalls(id: SessionId): Call[] {
    return this.matchRecords<Call>(id, actionableCalls, [], 'records_actionable_calls');
  }
  openRequests(id: SessionId): Snapshot['requests'] {
    return this.matchRecords(id, openRequests, [], 'records_open_requests');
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
    return this.db.transaction(() => {
      const { total } = this.db
        .query(
          "SELECT count(*) AS total FROM records INDEXED BY records_kind WHERE session_id=? AND kind='task'",
        )
        .get(id) as { total: number };
      const rows = this.db
        .query(
          `SELECT value FROM records INDEXED BY records_task_order
        WHERE session_id=? AND kind='task' ORDER BY ${taskOrder} LIMIT ? OFFSET ?`,
        )
        .all(id, limit, offset) as Row[];
      const tasks = rows.map(({ value }) => parseRecord(JSON.parse(value)) as Task);
      return { tasks, total };
    });
  }
  callByKey(
    id: SessionId,
    input: Pick<ToolCallData, 'taskId' | 'scope' | 'providerCallId'>,
  ): Call | undefined {
    const row = this.db
      .query(
        `SELECT value FROM records INDEXED BY records_call_key WHERE session_id=? AND kind='call'
        AND coalesce(json_extract(value,'$.data.taskId'),'')=? AND json_extract(value,'$.data.scope')=?
        AND json_extract(value,'$.data.providerCallId')=?`,
      )
      .get(id, input.taskId ?? '', input.scope, input.providerCallId) as Row | null;
    return row ? (parseRecord(JSON.parse(row.value)) as Call) : undefined;
  }
  interruptedCalls(id: SessionId, all: boolean, taskId?: ToolCallData['taskId']): Call[] {
    const predicate = `${unfinishedCalls}${all ? '' : " AND coalesce(json_extract(value,'$.data.taskId'),'')=? AND json_type(value,'$.data.typedMessageId') IS NULL"}`;
    return this.matchRecords<Call>(
      id,
      predicate,
      all ? [] : [taskId ?? ''],
      'records_unfinished_calls',
    );
  }
  taskCalls(id: SessionId, taskId: ToolCallData['taskId']): Call[] {
    return this.matchRecords<Call>(
      id,
      "kind='call' AND json_type(value,'$.data.result') IS NOT NULL AND json_extract(value,'$.data.taskId') IS ?",
      [taskId ?? null],
      'records_call_results',
    );
  }
  hasWorkingTasks(id: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_working_tasks WHERE session_id=? AND ${workingTasks} AND state<>'waiting_input' LIMIT 1`,
      )
      .get(id);
  }
  pendingDelivery(id: SessionId): Attempt[] {
    return this.matchRecords<Attempt>(id, pendingAttempts, [], 'records_pending_attempts');
  }
  deliveryAttempts(id: SessionId, messageId: string): Attempt[] {
    return this.matchRecords<Attempt>(
      id,
      "kind='att' AND json_extract(value,'$.data.messageId')=?",
      [messageId],
      'records_message_attempts',
    );
  }
  pendingNotices(id: SessionId): Snapshot['tasks'] {
    return this.matchRecords(id, taskNotices, [], 'records_task_notices');
  }
  messages(id: SessionId, selection: 'all' | 'open' | 'queued' = 'all'): Message[] {
    if (selection === 'open')
      return this.matchRecords(id, openMessages, [], 'records_open_messages');
    if (selection === 'queued')
      return this.matchRecords(id, deliverableMessages, [], 'records_queued_messages');
    return this.matchRecords(id, "kind='msg'");
  }
  keyedNotices(id: SessionId, key: string, principal: string, taskId?: TaskId): Message[] {
    return this.matchRecords(id, noticeReplacementCandidates, [key, principal, taskId ?? null]);
  }
  hasAnnouncement(id: SessionId, origin: string, text: string): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_message_origin WHERE session_id=? AND kind='msg'
      AND json_extract(value,'$.data.originId')=? AND json_extract(value,'$.data.text')=? LIMIT 1`,
      )
      .get(id, origin, text);
  }
  hostedOnce(id: SessionId, resultId: string, work: () => void): void {
    this.transaction(() => {
      const added = this.db
        .query('INSERT INTO hosted_results VALUES(?,?) ON CONFLICT DO NOTHING RETURNING id')
        .get(id, resultId);
      if (added) work();
    });
  }
  external(id: SessionId, data: unknown): void {
    this.transaction(() => this.append(this.session(id), 'external.input', 'runtime', [id], data));
  }
  transcript(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined {
    return this.transaction(() => {
      const session = this.session(id);
      const entry = this.conversations.append(id, input);
      if (!entry) return;
      if (input.role !== 'agent') {
        this.voice.checkpoint(id);
        this.conversation.append(id, input.role, input.text);
      }
      this.append(session, 'conversation.transcript', 'runtime', [id], entry);
      if (entry.toolEvent?.kind === 'agent_result' || entry.toolEvent?.kind === 'task_reply')
        this.append(session, 'inbox.changed', 'runtime', [], {});
      return entry;
    });
  }
  markTranscript(
    id: SessionId,
    providerGen: number,
    responseId: string,
    hearing: 'played' | 'interrupted',
  ): void {
    this.transaction(() => {
      const session = this.session(id);
      for (const entry of this.conversations.markHearing(id, providerGen, responseId, hearing))
        this.append(session, 'conversation.transcript', 'runtime', [id], entry);
    });
  }
  recordEvent(id: SessionId, type: string, data: unknown): void {
    this.transaction(() => this.append(this.session(id), type, 'audio', [id], data));
  }
  runtimeFailure(id: SessionId, failure: RuntimeFailure): void {
    this.failures.record(
      id,
      failure,
      (data) =>
        this.transaction(() =>
          this.append(this.session(id), 'runtime.failure', 'runtime', [id], data),
        ).seq,
    );
  }
  diagnostic(
    id: SessionId,
    type: string,
    data: Record<string, unknown>,
    field: string,
    text: string,
  ): void {
    const clean = this.options.scrub?.text(text) ?? text;
    const preview = diagnosticPreview(clean);
    this.transaction(() => {
      const row = this.db.query('SELECT value FROM sessions WHERE id=?').get(id) as Row | null;
      if (!row) return;
      const session = parseSession(JSON.parse(row.value));
      const event = this.append(session, type, 'diagnostic', [id], {
        ...data,
        [field]: preview,
        ...(preview === clean ? {} : { truncated: true }),
      });
      if (preview === clean) return;
      let part = 0;
      for (let offset = 0; offset < clean.length; offset += 512)
        this.append(session, 'diagnostic.text', 'diagnostic', [id], {
          eventSeq: event.seq,
          part: part++,
          text: clean.slice(offset, offset + 512),
        });
    });
  }
  auditSecret(id: SessionId, data: SecretAudit): void {
    this.transaction(() => this.append(this.session(id), 'secret.updated', 'settings', [id], data));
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
  private matchRecords<T extends StateRecord>(
    id: SessionId,
    predicate: string,
    bindings: (string | null)[] = [],
    index?: string,
  ): T[] {
    return this.kernel.matchRecords<T>(id, predicate, bindings, index);
  }
  snapshot(id: SessionId, includeTyped = false): Snapshot {
    const now = this.voice.now();
    return this.db.transaction(() => ({
      session: this.session(id),
      tasks: this.matchRecords(id, openTasks, [], 'records_open_tasks'),
      requests: this.openRequests(id),
      messages: this.messages(id, 'queued').filter((message) => noticeIsCurrent(message, now)),
      ...(includeTyped
        ? { typed: this.typed.active(id), activeVoiceTools: this.voice.activeTools(id) }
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
