import type {
  AgentExecutionRoute,
  DatabasePort,
  LiveTransport,
  SessionId,
  TaskId,
} from '../contracts';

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

export interface Connection {
  owner: UsageOwner;
  time: string;
  baseline: UsageMeasure;
  boundaries: Partial<Record<(typeof metrics)[number], string>>;
  reading: number;
  usdPerMinute: number | null;
}

export type UsageReading = UsageMeasure & {
  reporting: 'delta' | 'cumulative';
  final?: true;
  evidenceId?: string;
};

export type UsageReader = Pick<DatabasePort, 'query'>;
export type Row = { value: string; closed_at?: string | null };
export const unconfirmed = 'final_connection_usage_unconfirmed';

export function readEvidence(row: Row): UsageEvidence {
  const entry = JSON.parse(row.value) as UsageEvidence;
  if (entry.gap === unconfirmed && row.closed_at === null) entry.gap = 'connection_usage_pending';
  return entry;
}

export function trackedSince(db: UsageReader | undefined): string | null {
  if (!db?.query("SELECT 1 FROM sqlite_schema WHERE name='usage_coverage'").get()) return null;
  const row = db.query('SELECT started_at FROM usage_coverage').get() as {
    started_at: string;
  } | null;
  return row?.started_at ?? null;
}

export function crossingEvidence(entry: UsageEvidence): UsageEvidence {
  const crossing = { ...entry, gap: 'usage_crosses_period_boundary' };
  for (const field of metrics) delete crossing[field];
  return crossing;
}

export function missingAmount(entry: UsageEvidence): string | undefined {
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
export function earliest(a: string, b: string): string {
  return a < b ? a : b;
}

export const metrics = ['seconds', 'inputTokens', 'outputTokens', 'totalTokens', 'usd'] as const;
