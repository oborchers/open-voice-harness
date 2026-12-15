import { costPeriods, costWarningReport, parseCostWarningPreferences, type Store } from '@ovh/core';
import type { CostWarningPeriod, CostWarningPreferences, CostWarnings } from '@ovh/core/contracts';
import { readDatabaseSnapshot } from '../platform/database';
import { clock, readLayerStrict, writeLayer, yieldToRuntime } from '../platform/runtime';

const defaults: CostWarningPreferences = { timeZone: 'UTC' };

function savedPreferences(path: string): CostWarningPreferences | undefined {
  try {
    const saved = readLayerStrict(path);
    return saved === undefined ? defaults : parseCostWarningPreferences(saved);
  } catch {
    return undefined;
  }
}

interface Report {
  key: string;
  periods: Promise<CostWarningPeriod[]>;
  pending: boolean;
}

function readReport(
  statePath: string,
  key: string,
  windows: ReturnType<typeof costPeriods>,
): Report {
  const report: Report = {
    key,
    pending: true,
    periods: readDatabaseSnapshot(statePath, (db) =>
      costWarningReport(db, windows, yieldToRuntime),
    ),
  };
  report.periods = report.periods.finally(() => {
    report.pending = false;
  });
  return report;
}

export function costWarningSettings(
  { home, statePath }: { home: string; statePath: string },
  usage: Store['usage'],
) {
  const path = `${home}/state/cost-warnings.toml`;
  let preferences = savedPreferences(path);
  let cached: Report | undefined;

  async function get(includeDisabled: boolean): Promise<CostWarnings> {
    preferences ??= savedPreferences(path);
    const saved = preferences ?? defaults;
    const base = {
      preferences: saved,
      preferencesAvailable: preferences !== undefined,
      coverageSince: usage.coverageSince,
    };
    if (!includeDisabled && saved.dailyUsd === undefined && saved.monthlyUsd === undefined)
      return { ...base, periods: [] };

    const windows = costPeriods(clock.now(), saved);
    const key = JSON.stringify([usage.revision, windows]);
    // Coalesce equivalent reads across browser tabs. If a newer revision arrived,
    // start it after the current snapshot finishes so scans do not pile up.
    if (cached?.key !== key && cached?.pending) {
      await cached.periods.catch(() => {});
      return get(includeDisabled);
    }
    const report = cached?.key === key ? cached : (cached = readReport(statePath, key, windows));
    try {
      const periods = await report.periods;
      return {
        ...base,
        periods: includeDisabled
          ? periods
          : periods.filter(({ thresholdUsd }) => thresholdUsd !== null),
      };
    } catch (error) {
      if (cached === report) cached = undefined;
      throw error;
    }
  }

  return {
    get,
    set(value: CostWarningPreferences) {
      writeLayer(path, value);
      preferences = value;
      return get(true);
    },
  };
}
