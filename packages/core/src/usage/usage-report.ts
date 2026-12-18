import type { ConversationUsageGroup, SessionId } from '../contracts';
import type { UsageReader, UsageEvidence, Row } from './evidence';
import { trackedSince, readEvidence, crossingEvidence, missingAmount } from './evidence';

const pageSize = 100;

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

export function summarize(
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

export function* conversationEvidence(db: UsageReader, session: SessionId) {
  const query = db.query(
    `SELECT e.value, c.closed_at FROM usage_evidence e LEFT JOIN usage_connections c USING(id)
       WHERE json_extract(e.value,'$.sessionId')=? AND (e.time,e.id)>(?,?)
       ORDER BY e.time,e.id LIMIT 256`,
  );
  let time = '';
  let id = '';
  for (;;) {
    const rows = query.all(session, time, id) as Row[];
    if (!rows.length) return;
    for (const row of rows) {
      const entry = readEvidence(row);
      ({ time, id } = entry);
      yield entry;
    }
  }
}

function* evidenceIn(db: UsageReader, range: { from: string; until: string }) {
  const query = db.query(
    `SELECT e.value, c.closed_at FROM usage_evidence e LEFT JOIN usage_connections c USING(id)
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
      const entry = readEvidence(row);
      time = entry.time;
      id = entry.id;
      if (entry.since && (entry.since < range.from || entry.time >= range.until)) {
        yield crossingEvidence(entry);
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

export function tally(groups: Map<string, ConversationUsageGroup>, entry: UsageEvidence): void {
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
