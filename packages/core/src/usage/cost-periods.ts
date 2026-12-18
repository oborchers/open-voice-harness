/// <reference lib="esnext.temporal" />

import type { CostWarningPeriod, CostWarningPreferences } from '../contracts';

type Window = Pick<CostWarningPeriod, 'period' | 'from' | 'until' | 'thresholdUsd'>;

export function costPeriods(now: string, preferences: CostWarningPreferences): Window[] {
  const { timeZone, dailyUsd, monthlyUsd } = preferences;
  const date = Temporal.Instant.from(now).toZonedDateTimeISO(timeZone).toPlainDate();
  const month = date.with({ day: 1 });
  const boundary = (day: Temporal.PlainDate) =>
    day.toZonedDateTime(timeZone).toInstant().toString({ smallestUnit: 'millisecond' });
  return [
    {
      period: 'day',
      from: boundary(date),
      until: boundary(date.add({ days: 1 })),
      thresholdUsd: dailyUsd ?? null,
    },
    {
      period: 'month',
      from: boundary(month),
      until: boundary(month.add({ months: 1 })),
      thresholdUsd: monthlyUsd ?? null,
    },
  ];
}
