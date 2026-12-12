import { InputError } from './contracts';
import { parseId } from './contracts';
import type {
  Call,
  Clock,
  DatabasePort,
  Event,
  Identity,
  Record as StateRecord,
  Session,
  SessionId,
  Snapshot,
  TranscriptInput,
  ConnectionRequest,
  Digest,
  SecretAudit,
} from './contracts';
import { ApprovalModes } from './approval-mode';
import { TypedInputs } from './typed-inputs';
import { Conversations } from './conversations';
import { ConversationMemory } from './conversation-memory';
import { VoiceState } from './voice-state';
import { migrate } from './migrations';
import { parseEvent, parseRecord, parseSession } from './validation';

export class Conflict extends Error {}
export class CursorExpired extends Error {}
type Row = { value: string };
export class Store {
  readonly typed: TypedInputs;
  readonly approvals: ApprovalModes;
  readonly voice: VoiceState;
  readonly conversation: ConversationMemory;
  readonly conversations: Conversations;
  private depth = 0;
  private publishing = false;
  private readonly listeners = new Set<(event: Event) => void>();
  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
    private readonly ids: Identity,
  ) {
    migrate(db);
    this.typed = new TypedInputs(db);
    this.approvals = new ApprovalModes(db);
    this.conversations = new Conversations(db, clock);
    this.conversation = new ConversationMemory(db, clock);
    this.voice = new VoiceState(db, clock);
  }

  transaction<T>(work: () => T): T {
    return this.atomic(work);
  }
  private readSession(id: SessionId): Session {
    const row = this.db.query('SELECT value FROM sessions WHERE id=?').get(id) as Row | null;
    if (!row) throw new Error('Session not found');
    return parseSession(JSON.parse(row.value));
  }
  private atomic<T>(work: () => T): T {
    const before = this.watermark();
    this.depth++;
    let result: T;
    try {
      result = this.db.transaction(work);
    } finally {
      this.depth--;
    }
    if (this.depth === 0 && !this.publishing) this.publish(before);
    return result;
  }
  private publish(cursor: number): void {
    this.publishing = true;
    try {
      for (;;) {
        const events = this.events(cursor);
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
    if (selected && !fresh) return this.readSession(selected);
    const row = this.db
      .query('SELECT value FROM sessions WHERE folder=? ORDER BY rowid DESC LIMIT 1')
      .get(folder) as Row | null;
    if (row && !fresh) {
      const session = parseSession(JSON.parse(row.value));
      if (session.state !== 'ended') {
        this.conversations.select(folder, session.id);
        return session;
      }
    }
    return this.create(folder);
  }
  create(folder: string): Session {
    return this.atomic(() => {
      const session: Session = {
        id: parseId('ses', this.ids.next('ses')),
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
      source,
      refs,
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      data,
    });
    this.db.query('UPDATE events SET value=? WHERE seq=?').run(JSON.stringify(event), seq);
    return event;
  }
  idempotentResult<T>(scope: string, key: string): T | undefined {
    const row = this.db
      .query('SELECT result FROM idempotency WHERE scope=? AND key=?')
      .get(scope, key) as { result: string } | null;
    return row ? (JSON.parse(row.result) as T) : undefined;
  }
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T {
    if (!key.trim()) throw new InputError('Idempotency-Key is required');
    return this.atomic(() => {
      const prior = this.db
        .query('SELECT fingerprint,result FROM idempotency WHERE scope=? AND key=?')
        .get(scope, key) as { fingerprint: string; result: string } | null;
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
  connect(id: SessionId, kind: ConnectionRequest['kind']): Session {
    return this.atomic(() => {
      const session = this.readSession(id);
      const field = {
        client: 'clientGen',
        provider: 'providerGen',
        backend: 'backendGen',
        playback: 'playbackEpoch',
      } as const;
      session[field[kind]]++;
      if (kind === 'client') session.state = 'live';
      this.db.query('UPDATE sessions SET value=? WHERE id=?').run(JSON.stringify(session), id);
      this.append(session, `connection.${kind}`, 'runtime', [id], session);
      return session;
    });
  }
  claimVoice(
    id: SessionId,
    expected: number,
    input: { token: string; resumeToken?: string; newStart?: boolean },
    digest: Digest,
  ) {
    return this.atomic(() => {
      if (this.readSession(id).clientGen !== expected) throw new Conflict('taken_over');
      const recovery = this.voice.claim(id, input, digest);
      const session = this.connect(id, 'client');
      return { session, ...recovery };
    });
  }
  voiceStatus(id: SessionId, state: Session['state']): void {
    this.atomic(() => {
      const session = this.readSession(id);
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
    const session = this.readSession(id);
    return Object.entries(generations).every(
      ([key, value]) => session[key as keyof Session] === value,
    );
  }
  putRecord(record: StateRecord): void {
    this.atomic(() => {
      const value = parseRecord(record);
      const prior = this.db.query('SELECT session_id FROM records WHERE id=?').get(value.id) as {
        session_id: string;
      } | null;
      if (prior && prior.session_id !== value.sessionId)
        throw new Conflict('Record belongs to another session');
      const session = this.readSession(value.sessionId);
      this.db
        .query(
          'INSERT INTO records VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
        )
        .run(value.id, value.sessionId, JSON.stringify(value));
      this.append(session, 'record.changed', 'runtime', [value.id], value);
      if (
        value.id.startsWith('task_') &&
        ['completed', 'failed', 'cancelled'].includes(value.state)
      ) {
        const data = value.data;
        const output =
          data && typeof data === 'object' && !Array.isArray(data) ? data['output'] : undefined;
        if (
          typeof output === 'string' &&
          output &&
          !this.conversations
            .history(value.sessionId)
            .some((entry) => entry.taskId === value.id && entry.kind === undefined)
        )
          this.transcript(value.sessionId, {
            role: 'agent',
            origin: 'agent',
            hearing: 'uncertain',
            text: output,
            taskId: parseId('task', value.id),
          });
      }
    });
  }
  calls(id: SessionId): Call[] {
    return (this.db.query('SELECT value FROM records WHERE session_id=?').all(id) as Row[])
      .map((row) => parseRecord(JSON.parse(row.value)))
      .filter((record): record is Call => record.id.startsWith('call_'));
  }
  external(id: SessionId, data: unknown): void {
    this.atomic(() => this.append(this.readSession(id), 'external.input', 'runtime', [id], data));
  }
  transcript(id: SessionId, input: TranscriptInput): void {
    this.atomic(() => {
      const session = this.readSession(id);
      const entry = this.conversations.append(id, input);
      if (!entry) return;
      if (input.role !== 'agent') {
        this.voice.transcript(id, input.role, input.text);
        this.conversation.append(id, input.role, input.text);
      }
      this.append(session, 'conversation.transcript', 'runtime', [id], entry);
    });
  }
  confirmTranscriptPlayback(id: SessionId, providerGen: number, responseId: string): void {
    this.atomic(() => {
      const session = this.readSession(id);
      for (const entry of this.conversations.confirmPlayback(id, providerGen, responseId))
        this.append(session, 'conversation.transcript', 'runtime', [id], entry);
    });
  }
  recordEvent(id: SessionId, type: string, data: unknown): void {
    this.atomic(() => this.append(this.readSession(id), type, 'audio', [id], data));
  }
  auditSecret(id: SessionId, data: SecretAudit): void {
    this.atomic(() => this.append(this.readSession(id), 'secret.updated', 'settings', [id], data));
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
  snapshot(id: SessionId): Snapshot {
    return this.db.transaction(() => {
      const session = this.readSession(id);
      const records = (
        this.db.query('SELECT value FROM records WHERE session_id=?').all(id) as Row[]
      ).map((row) => parseRecord(JSON.parse(row.value)));
      return {
        session,
        tasks: records.filter(
          (r): r is Snapshot['tasks'][number] =>
            r.id.startsWith('task_') &&
            [
              'queued',
              'accepted',
              'starting',
              'running',
              'waiting_input',
              'cancel_requested',
              'unknown',
            ].includes(r.state),
        ),
        requests: records.filter(
          (r): r is Snapshot['requests'][number] => r.id.startsWith('req_') && r.state === 'open',
        ),
        messages: records.filter(
          (r): r is Snapshot['messages'][number] =>
            r.id.startsWith('msg_') && ['queued', 'uncertain'].includes(r.state),
        ),
        watermark: this.watermark(),
      };
    });
  }
  eventCount(id: SessionId, type: string): number {
    return (
      this.db
        .query(
          "SELECT count(*) AS count FROM events WHERE session_id=? AND json_extract(value,'$.type')=?",
        )
        .get(id, type) as { count: number }
    ).count;
  }
  events(after: number, limit = Number.MAX_SAFE_INTEGER, sessionId?: SessionId): Event[] {
    const { floor } = this.db.query('SELECT floor FROM retention').get() as { floor: number };
    if (!Number.isSafeInteger(after) || after < 0 || after > this.watermark())
      throw new InputError('Invalid event cursor');
    if (after < floor) throw new CursorExpired('Event cursor expired; take a new snapshot');
    return (
      (sessionId
        ? this.db
            .query('SELECT value FROM events WHERE seq>? AND session_id=? ORDER BY seq LIMIT ?')
            .all(after, sessionId, limit)
        : this.db
            .query('SELECT value FROM events WHERE seq>? ORDER BY seq LIMIT ?')
            .all(after, limit)) as Row[]
    ).map((row) => parseEvent(JSON.parse(row.value)));
  }
  prune(): void {
    const cutoff = new Date(Date.parse(this.clock.now()) - 30 * 24 * 60 * 60 * 1000).toISOString();
    this.db.transaction(() => {
      const { floor } = this.db
        .query('SELECT coalesce(max(seq),0) AS floor FROM events WHERE time<?')
        .get(cutoff) as { floor: number };
      this.db.query('UPDATE retention SET floor=max(floor,?)').run(floor);
      this.db.query('DELETE FROM events WHERE time<?').run(cutoff);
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
    this.db.close();
  }
}
