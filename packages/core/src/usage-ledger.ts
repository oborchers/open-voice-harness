import type {
  AgentExecutionRoute,
  Clock,
  ConversationUsageGroup,
  CostWarningPeriod,
  CostWarningPreferences,
  CostWarnings,
  LiveTransport,
  DatabasePort,
  SessionId,
  TaskId,
  TypedMessageId,
} from './contracts';
import { costPeriods } from './cost-periods';
import { usdUnits, usdValue } from './usage-usd';

export interface UsageOwner {
  source: 'voice' | 'reasoning' | 'text' | 'summary' | 'title' | 'builtin' | 'tool' | 'agent';
  payer: 'operator' | 'external' | 'unknown';
  executionRoute: AgentExecutionRoute;
  sessionId: SessionId;
  provider?: string;
  model?: string;
  reference?: string;
  taskId?: TaskId;
  workingFolder?: string;
  providerGen?: number;
  priceVersion?: string;
  priceSource?: string;
  transport?: LiveTransport;
}

export interface UsageMeasure {
  seconds?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  requests?: number;
  credits?: number;
  usd?: number;
  estimated?: true;
  gap?: string;
  includedIn?: string;
}
export interface UsageEvidence extends UsageOwner, UsageMeasure {
  id: string;
  time: string;
  /** A cumulative increase belongs somewhere within this interval. */
  since?: string;
}

interface Connection {
  owner: UsageOwner;
  time: string;
  baseline: UsageMeasure;
  boundaries: Partial<Record<(typeof metrics)[number], string>>;
  reading: number;
  usdPerMinute: number | null;
}

type UsageReading = UsageMeasure & {
  reporting: 'delta' | 'cumulative';
  final?: true;
  evidenceId?: string;
};

type UsageReader = Pick<DatabasePort, 'query'>;
type Row = { value: string };
const unconfirmed = 'final_connection_usage_unconfirmed';
const pageSize = 100;

export class UsageLedger {
  private closed = false;

  constructor(
    private readonly db: DatabasePort,
    private readonly clock: Clock,
  ) {
    db.query(
      'INSERT INTO usage_coverage SELECT ? WHERE NOT EXISTS (SELECT 1 FROM usage_coverage)',
    ).run(clock.now());
  }

  restart(): void {
    // A previous process can no longer produce observations. Bound any pending interval
    // by its last known timestamp instead of treating its connection as still open.
    this.db.query('UPDATE usage_connections SET closed_at=seen_at WHERE closed_at IS NULL').run();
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
    this.db
      .query('INSERT INTO usage_evidence VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
      .run(id, time, JSON.stringify({ ...owner, ...measure, id, time }));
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
    this.db
      .query('UPDATE usage_evidence SET value=?, time=? WHERE id=? AND value<>?')
      .run(JSON.stringify(updated), updated.time, id, JSON.stringify(updated));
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
    this.db
      .query('UPDATE usage_connections SET closed_at=? WHERE id=? AND closed_at IS NULL')
      .run(this.clock.now(), connectionKey(session, generation));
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
      }
      if (reading.final && (measure.seconds !== undefined || measure.usd !== undefined)) {
        this.closeVoice(session, generation);
        this.resolve(key, {});
      }
    });
  }

  conversation(session: SessionId, createdAt: string) {
    const coverageSince = trackedSince(this.db);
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

  costWarnings(preferences: CostWarningPreferences, includeDisabled: boolean): CostWarnings {
    const coverageSince = trackedSince(this.db)!;
    const periods =
      includeDisabled || preferences.dailyUsd !== undefined || preferences.monthlyUsd !== undefined
        ? costPeriods(this.clock.now(), preferences)
            .filter(({ thresholdUsd }) => includeDisabled || thresholdUsd !== null)
            .map((window) => periodCosts(window, evidenceIn(this.db, window)))
        : [];
    return { preferences, coverageSince, periods };
  }

  close(): void {
    this.closed = true;
  }
}

function connectionKey(session: SessionId, generation: number) {
  return JSON.stringify(['voice', session, generation]);
}

const metrics = ['seconds', 'inputTokens', 'outputTokens', 'totalTokens', 'usd'] as const;

function voiceMeasure(reading: UsageReading, connection: Connection): UsageMeasure {
  const values: UsageMeasure = {};
  for (const field of metrics) {
    const value = reading[field];
    if (value !== undefined && Number.isFinite(value) && value >= 0) values[field] = value;
  }
  if (
    values.usd === undefined &&
    values.seconds !== undefined &&
    connection.usdPerMinute !== null
  ) {
    values.usd = (values.seconds * connection.usdPerMinute) / 60;
    values.estimated = true;
  }
  if (reading.estimated) values.estimated = true;
  if (reading.gap) values.gap = reading.gap;
  return values;
}

function cumulativeSample(
  connection: Connection,
  current: UsageMeasure,
  time: string,
  identified: boolean,
): (UsageMeasure & { since?: string }) | undefined {
  const difference: UsageMeasure = {};
  let since = time;
  let observed = false;
  for (const field of metrics) {
    const total = current[field];
    const previous = connection.baseline[field];
    if (total === undefined || (previous !== undefined && total < previous)) continue;
    if (total === previous && !identified) continue;
    if (total !== previous) {
      difference[field] =
        field === 'usd'
          ? usdValue(usdUnits(total) - usdUnits(previous ?? 0))
          : total - (previous ?? 0);
      since = earliest(since, connection.boundaries[field] ?? connection.time);
    }
    connection.baseline[field] = total;
    connection.boundaries[field] = time;
    observed = true;
  }
  if (observed)
    return {
      ...difference,
      ...(since < time ? { since } : {}),
      ...(current.gap ? { gap: current.gap } : {}),
      ...(current.estimated && difference.usd !== undefined ? { estimated: true } : {}),
    };
}

function earliest(a: string, b: string): string {
  return a < b ? a : b;
}

function periodCosts(
  window: ReturnType<typeof costPeriods>[number],
  entries: Iterable<UsageEvidence>,
): CostWarningPeriod {
  const missing = new Map<string, number>();
  let externalSamples = 0;
  let reported: bigint | null = null;
  let estimated: bigint | null = null;
  for (const entry of entries) {
    if (entry.payer === 'external') {
      externalSamples++;
      continue;
    }
    const gap = missingAmount(entry);
    if (gap) missing.set(gap, (missing.get(gap) ?? 0) + 1);
    if (entry.payer !== 'operator' || entry.usd === undefined) continue;
    const amount = usdUnits(entry.usd);
    if (entry.estimated) estimated = (estimated ?? 0n) + amount;
    else reported = (reported ?? 0n) + amount;
  }
  const { thresholdUsd } = window;
  return {
    ...window,
    reached:
      thresholdUsd !== null && (reported ?? 0n) + (estimated ?? 0n) >= usdUnits(thresholdUsd),
    reportedUsd: reported === null ? null : usdValue(reported),
    estimatedUsd: estimated === null ? null : usdValue(estimated),
    missing: Object.fromEntries(missing),
    externalSamples,
  };
}

export function usageReport(
  db: UsageReader | undefined,
  range: { from: string; until: string; offset: number },
) {
  const coverageSince = trackedSince(db);
  const groups = new Map<string, ConversationUsageGroup>();
  const evidence: UsageEvidence[] = [];
  let count = 0;
  if (db && coverageSince) {
    for (const entry of evidenceIn(db, range)) {
      if (count >= range.offset && evidence.length < pageSize) evidence.push(entry);
      count++;
      tally(groups, entry);
    }
  }
  return {
    ...range,
    ...summarize(groups, coverageSince, range.from),
    evidence,
    nextOffset: range.offset + pageSize < count ? range.offset + pageSize : null,
  };
}

function summarize(
  groups: Map<string, ConversationUsageGroup>,
  coverageSince: string | null,
  from: string,
) {
  const totals = [...groups.values()];
  const own = totals.filter(({ payer }) => payer === 'operator');
  return {
    coverageSince,
    currency: 'USD' as const,
    complete:
      coverageSince !== null &&
      from >= coverageSince &&
      totals.every(({ payer, missing }) => payer === 'external' || !Object.keys(missing).length),
    knownUsd: own.reduce((sum, group) => sum + group.reportedUsd + group.estimatedUsd, 0),
    totals,
  };
}

function* conversationEvidence(db: UsageReader, session: SessionId) {
  const query = db.query(
    `SELECT value FROM usage_evidence
       WHERE json_extract(value,'$.sessionId')=? AND (time,id)>(?,?)
       ORDER BY time,id LIMIT 256`,
  );
  let time = '';
  let id = '';
  for (;;) {
    const rows = query.all(session, time, id) as Row[];
    if (!rows.length) return;
    for (const row of rows) {
      const entry = JSON.parse(row.value) as UsageEvidence;
      ({ time, id } = entry);
      yield entry;
    }
  }
}

function trackedSince(db: UsageReader | undefined): string | null {
  if (!db?.query("SELECT 1 FROM sqlite_schema WHERE name='usage_coverage'").get()) return null;
  const row = db.query('SELECT started_at FROM usage_coverage').get() as {
    started_at: string;
  } | null;
  return row?.started_at ?? null;
}

function* evidenceIn(db: UsageReader, range: { from: string; until: string }) {
  const query = db.query(
    `SELECT e.value FROM usage_evidence e LEFT JOIN usage_connections c USING(id)
      WHERE (e.time,e.id)>(?,?) AND (
        (e.time>=? AND e.time<?) OR
        (e.time>=? AND json_extract(e.value,'$.since')<?) OR
        (e.time<? AND json_extract(e.value,'$.gap')='final_connection_usage_unconfirmed'
         AND (c.closed_at IS NULL OR c.closed_at>?))
      )
      ORDER BY e.time,e.id LIMIT 256`,
  );
  let time = '';
  let id = '';
  for (;;) {
    const rows = query.all(
      time,
      id,
      range.from,
      range.until,
      range.from,
      range.until,
      range.until,
      range.from,
    ) as Row[];
    if (!rows.length) return;
    for (const row of rows) {
      const entry = JSON.parse(row.value) as UsageEvidence;
      time = entry.time;
      id = entry.id;
      if (entry.since && (entry.since < range.from || entry.time >= range.until)) {
        for (const field of metrics) delete entry[field];
        yield { ...entry, gap: 'usage_crosses_period_boundary' };
      } else yield entry;
    }
  }
}

const measured = [
  'requests',
  'credits',
  'seconds',
  'inputTokens',
  'outputTokens',
  'totalTokens',
] as const;

function tally(groups: Map<string, ConversationUsageGroup>, entry: UsageEvidence): void {
  const group = groupFor(groups, entry);
  for (const field of measured) {
    const value = entry[field];
    if (value === undefined) continue;
    group[field] += value;
    if (!group.measured.includes(field)) group.measured.push(field);
  }
  if (entry.usd !== undefined) {
    group[entry.estimated ? 'estimatedUsd' : 'reportedUsd'] += entry.usd;
    group.pricedSamples++;
  }
  const gap = missingAmount(entry);
  if (gap) group.missing[gap] = (group.missing[gap] ?? 0) + 1;
}

function groupFor(
  groups: Map<string, ConversationUsageGroup>,
  entry: UsageEvidence,
): ConversationUsageGroup {
  const { source, payer, provider, model, executionRoute, transport, priceVersion, priceSource } =
    entry;
  const key = JSON.stringify([
    source,
    payer,
    provider,
    model,
    executionRoute,
    transport,
    priceVersion,
    priceSource,
  ]);
  const existing = groups.get(key);
  if (existing) return existing;
  const group: ConversationUsageGroup = {
    source,
    payer,
    executionRoute,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(transport ? { transport } : {}),
    ...(priceSource ? { priceSource } : {}),
    ...(priceVersion ? { priceVersion } : {}),
    requests: 0,
    credits: 0,
    seconds: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    measured: [],
    reportedUsd: 0,
    estimatedUsd: 0,
    pricedSamples: 0,
    missing: {},
  };
  groups.set(key, group);
  return group;
}

function missingAmount(entry: UsageEvidence): string | undefined {
  return (
    entry.gap ??
    (entry.payer === 'unknown'
      ? 'payer_unknown'
      : entry.payer === 'operator' &&
          entry.usd === undefined &&
          !entry.includedIn &&
          (entry.requests || metrics.some((field) => entry[field] !== undefined))
        ? 'amount_unavailable'
        : undefined)
  );
}
