import type {
  AgentExecutionRoute,
  Clock,
  ConversationUsageGroup,
  DatabasePort,
  SessionId,
  TaskId,
  TypedMessageId,
} from '../contracts';
import type {
  UsageOwner,
  UsageMeasure,
  UsageEvidence,
  Connection,
  UsageReading,
  Row,
} from './evidence';
import { trackedSince, unconfirmed, metrics } from './evidence';
import { voiceMeasure, cumulativeSample } from './voice-measure';
import { conversationEvidence, tally, summarize } from './usage-report';

export class UsageLedger {
  private closed = false;
  private changes = 0;
  readonly coverageSince: string;

  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {
    db.query(
      'INSERT INTO usage_coverage SELECT ? WHERE NOT EXISTS (SELECT 1 FROM usage_coverage)',
    ).run(clock.now());
    this.coverageSince = trackedSince(db)!;
  }

  get revision(): number {
    return this.changes;
  }

  restart(): void {
    // A previous process can no longer produce observations. Bound any pending interval
    // by its last known timestamp instead of treating its connection as still open.
    this.db.query('UPDATE usage_connections SET closed_at=seen_at WHERE closed_at IS NULL').run();
    this.changes++;
  }

  acceptAgent(
    taskId: TaskId,
    sessionId: SessionId,
    target: {
      executionRoute: AgentExecutionRoute;
      model?: string | undefined;
      workingFolder?: string;
    },
  ): void {
    const { executionRoute, model, workingFolder } = target;
    const payer =
      executionRoute === 'agent_managed'
        ? 'external'
        : executionRoute === 'direct_model_api'
          ? 'operator'
          : 'unknown';
    this.record(taskId, {
      source: 'agent',
      payer,
      executionRoute,
      sessionId,
      taskId,
      ...(model ? { model } : {}),
      ...(workingFolder ? { workingFolder } : {}),
    });
  }

  record(id: string, owner: UsageOwner, measure: UsageMeasure = {}, time = this.clock.now()) {
    if (this.closed) return;
    const inserted = this.db
      .query('INSERT INTO usage_evidence VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING id')
      .get(id, time, JSON.stringify({ ...owner, ...measure, id, time }));
    if (inserted) this.changes++;
  }

  /** Keep original ownership and time when delayed evidence resolves a dispatched request. */
  resolve(id: string, measure: UsageMeasure & Pick<UsageOwner, 'priceSource'>): void {
    if (this.closed) return;
    const evidence = this.evidence(id);
    if (!evidence) return;
    if (
      !evidence.gap &&
      (measure.usd === undefined ||
        measure.estimated ||
        (evidence.usd !== undefined && !evidence.estimated))
    )
      return;
    delete evidence.gap;
    if (measure.usd !== undefined) delete evidence.estimated;
    this.db
      .query('UPDATE usage_evidence SET value=? WHERE id=?')
      .run(JSON.stringify({ ...evidence, ...measure }), id);
    this.changes++;
  }

  finishResponse(
    id: string,
    input: UsageMeasure & { model?: string | undefined; time?: string | undefined },
  ): void {
    if (this.closed) return;
    const evidence = this.evidence(id);
    if (!evidence) return;
    const { model, time, ...measure } = input;
    if (Object.keys(measure).length) delete evidence.gap;
    const updated = {
      ...evidence,
      ...measure,
      ...(model ? { model } : {}),
      time: time ?? evidence.time,
    };
    const value = JSON.stringify(updated);
    const changed = this.db
      .query('UPDATE usage_evidence SET value=?, time=? WHERE id=? AND value<>? RETURNING id')
      .get(value, updated.time, id, value);
    if (changed) this.changes++;
  }

  private evidence(id: string): UsageEvidence | undefined {
    const row = this.db.query('SELECT value FROM usage_evidence WHERE id=?').get(id) as Row | null;
    return row ? (JSON.parse(row.value) as UsageEvidence) : undefined;
  }

  openVoice(owner: UsageOwner, usdPerMinute: number | null): void {
    if (this.closed) return;
    this.db.transaction(() => {
      const id = connectionKey(owner.sessionId, owner.providerGen!);
      const time = this.clock.now();
      const connection: Connection = {
        owner,
        time,
        baseline: {},
        boundaries: {},
        reading: 0,
        usdPerMinute,
      };
      this.db
        .query('INSERT INTO usage_connections VALUES (?, ?, NULL, ?) ON CONFLICT DO NOTHING')
        .run(id, time, JSON.stringify(connection));
      this.record(id, owner, { gap: unconfirmed }, time);
    });
  }

  includeLiveText(sessionId: SessionId, generation: number, message: TypedMessageId): void {
    if (this.closed) return;
    const owner = this.evidence(connectionKey(sessionId, generation));
    if (!owner) return;
    const { payer, provider, model, executionRoute, transport } = owner;
    this.record(
      message,
      {
        source: 'text',
        payer,
        sessionId,
        executionRoute,
        reference: message,
        providerGen: generation,
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(transport ? { transport } : {}),
      },
      { requests: 1, includedIn: owner.id },
    );
  }

  voiceGap(session: SessionId, generation: number, gap: string): void {
    if (this.closed) return;
    const connection = connectionKey(session, generation);
    const tracked = this.voiceConnection(connection);
    if (tracked) this.record(JSON.stringify([connection, gap]), tracked.owner, { gap });
  }

  closeVoice(session: SessionId, generation: number): void {
    if (this.closed) return;
    const changed = this.db
      .query(
        'UPDATE usage_connections SET closed_at=? WHERE id=? AND closed_at IS NULL RETURNING id',
      )
      .get(this.clock.now(), connectionKey(session, generation));
    if (changed) this.changes++;
  }

  private voiceConnection(key: string): (Connection & { closedAt?: string }) | undefined {
    const row = this.db
      .query('SELECT value, closed_at FROM usage_connections WHERE id=?')
      .get(key) as (Row & { closed_at: string | null }) | null;
    return row
      ? {
          ...(JSON.parse(row.value) as Connection),
          ...(row.closed_at ? { closedAt: row.closed_at } : {}),
        }
      : undefined;
  }

  voice(session: SessionId, generation: number, reading: UsageReading): void {
    if (this.closed) return;
    this.db.transaction(() => {
      const key = connectionKey(session, generation);
      const connection = this.voiceConnection(key);
      if (!connection) return;
      if (reading.evidenceId && this.evidence(JSON.stringify([key, reading.evidenceId]))) return;
      const { closedAt, ...connectionState } = connection;
      // The final receipt can arrive after this connection ended and another one started.
      const time = reading.final && closedAt ? closedAt : this.clock.now();
      const measure = voiceMeasure(reading, connection);
      if (!metrics.some((field) => measure[field] !== undefined)) return;
      const sample =
        reading.reporting === 'cumulative'
          ? cumulativeSample(connectionState, measure, time, reading.evidenceId !== undefined)
          : measure;
      if (sample) {
        const id = JSON.stringify([key, reading.evidenceId ?? ++connectionState.reading]);
        const evidence: UsageEvidence = { ...connection.owner, ...sample, id, time };
        this.db
          .query('INSERT INTO usage_evidence VALUES (?, ?, ?)')
          .run(id, time, JSON.stringify(evidence));
        this.db
          .query('UPDATE usage_connections SET seen_at=?, value=? WHERE id=?')
          .run(time, JSON.stringify(connectionState), key);
        this.changes++;
      }
      if (reading.final && (measure.seconds !== undefined || measure.usd !== undefined)) {
        this.closeVoice(session, generation);
        this.resolve(key, {});
      }
    });
  }

  conversation(session: SessionId, createdAt: string) {
    const coverageSince = this.coverageSince;
    const groups = new Map<string, ConversationUsageGroup>();
    for (const entry of conversationEvidence(this.db, session)) tally(groups, entry);
    const result = summarize(groups, coverageSince, createdAt);
    return {
      ...result,
      knownUsd: result.totals.some(
        ({ payer, pricedSamples }) => payer === 'operator' && pricedSamples,
      )
        ? result.knownUsd
        : null,
    };
  }

  close(): void {
    this.closed = true;
  }
}

function connectionKey(session: SessionId, generation: number) {
  return JSON.stringify(['voice', session, generation]);
}
