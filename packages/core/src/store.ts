import { inboxSourceChanged } from './inbox-preferences';
import { ConversationTextModels } from './conversation-text-models';
import { eventQuery, type EventScope } from './event-scope';
export type { EventScope } from './event-scope';
import { UsageLedger } from './usage-ledger';
import { diagnosticPreview, InputError, parseId, type RuntimeFailure } from './contracts';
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
  initializeSchema,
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
import { parseEvent, parseRecord, parseSession } from './validation';
import { AcpOutput } from './acp-output';
import { RuntimeFailures } from './runtime-failures';
import { RemoteMcpJournal } from './remote-mcp';
import { agentTranscript, callTranscript } from './tool-transcript';
import { ConversationOutcomes } from './conversation-outcomes';
import { MessageAccess } from './message-access';
import { ResultReading } from './result-reading';

export class Conflict extends Error {}
export class CursorExpired extends Error {}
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
  readonly messageAccess: MessageAccess;
  readonly resultReading: ResultReading;
  readonly acpOutput: AcpOutput;
  readonly remoteMcp: RemoteMcpJournal;
  readonly outcomes: ConversationOutcomes;
  private readonly failures: RuntimeFailures;
  private depth = 0;
  private publishing = false;
  private readonly listeners = new Set<(event: Event) => void>();
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
    private readonly ids: Identity,
    private readonly options: StoreOptions,
  ) {
    initializeSchema(db);
    this.usage = new UsageLedger(db, clock);
    this.typed = new TypedInputs(db);
    this.approvals = new ApprovalModes(db);
    this.conversations = new Conversations(db, clock, options.digest);
    this.textModels = new ConversationTextModels(db);
    this.messageAccess = new MessageAccess(db);
    this.resultReading = new ResultReading(db, this.conversations.inbox.preferences);
    this.conversation = new ConversationMemory(db, clock);
    this.voice = new VoiceState(db, clock);
    this.acpOutput = new AcpOutput(db);
    this.remoteMcp = new RemoteMcpJournal(this, db);
    this.outcomes = new ConversationOutcomes(db);
    this.failures = new RuntimeFailures(db, clock, options.logFailure);
  }

  session(id: SessionId): Session {
    const row = this.db.query('SELECT value FROM sessions WHERE id=?').get(id) as Row | null;
    if (!row) throw new Error('Session not found');
    return parseSession(JSON.parse(row.value));
  }
  transaction<T>(work: () => T): T {
    const before =
      this.depth === 0 && !this.publishing && this.listeners.size ? this.watermark() : undefined;
    this.depth++;
    let result: T;
    try {
      result = this.db.transaction(work);
    } finally {
      this.depth--;
    }
    if (before !== undefined) this.publish(before);
    return result;
  }
  private publish(cursor: number): void {
    this.publishing = true;
    try {
      for (;;) {
        const events = this.events(cursor, 64);
        if (!events.length) return;
        for (const event of events) {
          cursor = event.seq;
          this.notify(event);
        }
      }
    } finally {
      this.publishing = false;
    }
  }
  private notify(event: Event): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        this.listeners.delete(listener);
      }
    }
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
      this.db
        .query('INSERT INTO sessions VALUES(?,?,?)')
        .run(session.id, folder, JSON.stringify(session));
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
    const time = this.clock.now();
    this.db
      .query('INSERT INTO events(session_id,time,value) VALUES(?,?,?)')
      .run(session.id, time, '{}');
    const { seq } = this.db.query('SELECT last_insert_rowid() AS seq').get() as { seq: number };
    const event = parseEvent({
      schemaVersion: 1,
      seq,
      time,
      type,
      sessionId: session.id,
      source: this.options.scrub?.text(source) ?? source,
      refs,
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      data: this.options.scrub?.data(data) ?? data,
    });
    this.db.query('UPDATE events SET value=? WHERE seq=?').run(JSON.stringify(event), seq);
    return event;
  }
  idempotentResult<T>(scope: string, key: string): T | undefined {
    const row = this.replay(scope, key);
    return row ? (JSON.parse(row.result) as T) : undefined;
  }
  private replay(scope: string, key: string) {
    const row = this.db
      .query('SELECT fingerprint,result FROM idempotency WHERE scope=? AND key=?')
      .get(scope, key) as { fingerprint: string; result: string } | null;
    if (row?.result === '') throw new Conflict('Idempotency key belongs to a deleted conversation');
    return row;
  }
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T {
    if (!key.trim()) throw new InputError('Idempotency-Key is required');
    return this.transaction(() => {
      const prior = this.replay(scope, key);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new Conflict('Idempotency key reused for a different request');
        return JSON.parse(prior.result) as T;
      }
      const value = work();
      this.db
        .query('INSERT INTO idempotency VALUES(?,?,?,?)')
        .run(scope, key, fingerprint, JSON.stringify(value));
      return value;
    });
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
      this.db.query('UPDATE sessions SET value=? WHERE id=?').run(JSON.stringify(session), id);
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
      this.db.query('UPDATE sessions SET value=? WHERE id=?').run(JSON.stringify(session), id);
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
      const value = parseRecord(record);
      const prior = this.db
        .query("SELECT session_id,json_extract(value,'$.state') AS state FROM records WHERE id=?")
        .get(value.id) as {
        session_id: string;
        state: string;
      } | null;
      if (prior && prior.session_id !== value.sessionId)
        throw new Conflict('Record belongs to another session');
      const session = this.session(value.sessionId);
      const encoded = JSON.stringify(value);
      this.db
        .query(
          'INSERT INTO records(id,session_id,value) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
        )
        .run(value.id, value.sessionId, encoded);
      this.append(session, 'record.changed', 'runtime', [value.id], JSON.parse(encoded));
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
      if (this.resultReading.changesInbox(id, entry))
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
    return (
      this.db
        .query("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='events'),0) AS seq")
        .get() as { seq: number }
    ).seq;
  }
  record(id: string): StateRecord | undefined {
    const row = this.db.query('SELECT value FROM records WHERE id=?').get(id) as Row | null;
    return row ? parseRecord(JSON.parse(row.value)) : undefined;
  }
  records(id: SessionId): StateRecord[] {
    return (this.db.query('SELECT value FROM records WHERE session_id=?').all(id) as Row[]).map(
      (row) => parseRecord(JSON.parse(row.value)),
    );
  }
  private matchRecords<T extends StateRecord>(
    id: SessionId,
    predicate: string,
    bindings: (string | null)[] = [],
    index?: string,
  ): T[] {
    return (
      this.db
        .query(
          `SELECT value FROM records${index ? ` INDEXED BY ${index}` : ''} WHERE session_id=? AND ${predicate} ORDER BY rowid`,
        )
        .all(id, ...bindings) as Row[]
    ).map((row) => parseRecord(JSON.parse(row.value)) as T);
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
      inboxVersion: this.inboxVersion(id),
      historyVersion: this.latestEvent(id, 'conversation.transcript'),
    }));
  }
  private latestEvent(id: SessionId, type: string): number {
    return (
      this.db
        .query(
          "SELECT coalesce(max(seq),0) AS seq FROM events INDEXED BY events_session_type WHERE session_id=? AND json_extract(value,'$.type')=?",
        )
        .get(id, type) as { seq: number }
    ).seq;
  }
  private inboxVersion(id: SessionId): number {
    return (
      this.db
        .query(
          `SELECT coalesce(max(seq),0) AS seq FROM events INDEXED BY events_type_seq
           WHERE json_extract(value,'$.type')='inbox.changed'
             AND EXISTS (SELECT 1 FROM sessions WHERE sessions.id=events.session_id
               AND folder=(SELECT folder FROM sessions WHERE id=?))`,
        )
        .get(id) as { seq: number }
    ).seq;
  }
  eventCount(id: SessionId, type: string): number {
    return (
      this.db
        .query(
          "SELECT count(*) AS count FROM events INDEXED BY events_session_type WHERE session_id=? AND json_extract(value,'$.type')=?",
        )
        .get(id, type) as { count: number }
    ).count;
  }
  validateCursor(after: number): void {
    const { floor } = this.db.query('SELECT floor FROM retention').get() as { floor: number };
    if (!Number.isSafeInteger(after) || after < 0 || after > this.watermark())
      throw new InputError('Invalid event cursor');
    if (after < floor) throw new CursorExpired('Event cursor expired; take a new snapshot');
  }
  replayExceeds(after: number, limit: number, sessionId?: SessionId, scope?: EventScope): boolean {
    const { where, values } = eventQuery(after, sessionId, scope);
    return Boolean(
      this.db
        .query(`SELECT 1 FROM events WHERE ${where} ORDER BY seq LIMIT 1 OFFSET ?`)
        .get(...values, limit),
    );
  }
  events(
    after: number,
    limit = Number.MAX_SAFE_INTEGER,
    sessionId?: SessionId,
    scope?: EventScope,
  ): Event[] {
    this.validateCursor(after);
    const { where, values } = eventQuery(after, sessionId, scope);
    const rows = this.db
      .query(`SELECT value FROM events WHERE ${where} ORDER BY seq LIMIT ?`)
      .all(...values, limit) as Row[];
    return rows.map((row) => parseEvent(JSON.parse(row.value)));
  }
  prune(limit = 512): boolean {
    const cutoff = new Date(Date.parse(this.clock.now()) - 30 * 24 * 60 * 60 * 1000).toISOString();
    return this.db.transaction(() => {
      const removed = this.db
        .query(
          `DELETE FROM events WHERE seq IN (
        SELECT seq FROM events INDEXED BY events_time_seq WHERE time<? ORDER BY time,seq LIMIT ?
      ) RETURNING seq`,
        )
        .all(cutoff, limit) as { seq: number }[];
      if (removed.length)
        this.db
          .query('UPDATE retention SET floor=max(floor,?)')
          .run(Math.max(...removed.map(({ seq }) => seq)));
      return removed.length === limit;
    });
  }
  subscribe(listener: (event: Event) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close(): void {
    this.listeners.clear();
    this.conversations.stopRecordings();
    this.usage.close();
    this.db.close();
  }
}
