import type { CostWarningPeriod } from '../contracts';
import type { costPeriods } from './cost-periods';
import type { UsageEvidence, UsageReader } from './evidence';
import { unconfirmed, earliest, missingAmount, crossingEvidence, readEvidence } from './evidence';
import { costRows } from './usage-cost-rows';
import { usdUnits, usdValue } from './usage-usd';

type CostWindow = ReturnType<typeof costPeriods>[number];

class PeriodCosts {
  private readonly missing = new Map<string, number>();
  private externalSamples = 0;
  private reported: bigint | null = null;
  private estimated: bigint | null = null;

  constructor(private readonly window: CostWindow) {}

  add(entry: UsageEvidence, closedAt: string | null): void {
    const evidence = periodEvidence(entry, this.window, closedAt);
    if (!evidence) return;
    if (evidence.payer === 'external') {
      this.externalSamples++;
      return;
    }
    const gap = missingAmount(evidence);
    if (gap) this.missing.set(gap, (this.missing.get(gap) ?? 0) + 1);
    if (evidence.payer !== 'operator' || evidence.usd === undefined) return;
    const amount = usdUnits(evidence.usd);
    if (evidence.estimated) this.estimated = (this.estimated ?? 0n) + amount;
    else this.reported = (this.reported ?? 0n) + amount;
  }

  result(): CostWarningPeriod {
    const { reported, estimated, window, missing, externalSamples } = this;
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
}

function periodEvidence(
  entry: UsageEvidence,
  { from, until }: CostWindow,
  closedAt: string | null,
) {
  if (entry.time < from)
    return (entry.gap === unconfirmed || entry.gap === 'connection_usage_pending') &&
      (closedAt === null || closedAt > from)
      ? entry
      : undefined;
  if (entry.since && entry.since < until && (entry.since < from || entry.time >= until))
    return crossingEvidence(entry);
  if (entry.time < until) return entry;
}

/** Call with a read snapshot so both periods use the same journal across yields. */
export async function costWarningReport(
  db: UsageReader,
  windows: CostWindow[],
  yieldToRuntime: () => Promise<void>,
): Promise<CostWarningPeriod[]> {
  if (!windows.length) return [];
  const periods = windows.map((window) => new PeriodCosts(window));
  const from = windows.map((window) => window.from).reduce(earliest);
  for (const rows of costRows(db, from)) {
    for (const row of rows) {
      const entry = readEvidence(row);
      for (const period of periods) period.add(entry, row.closed_at);
    }
    await yieldToRuntime();
  }
  return periods.map((period) => period.result());
}
