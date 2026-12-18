import type { Connection, UsageReading, UsageMeasure } from './evidence';
import { metrics, earliest } from './evidence';
import { usdUnits, usdValue } from './usage-usd';

export function voiceMeasure(reading: UsageReading, connection: Connection): UsageMeasure {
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

export function cumulativeSample(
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
      difference[field] = measureDifference(field, total, previous ?? 0);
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

function measureDifference(field: (typeof metrics)[number], total: number, previous: number) {
  return field === 'usd' ? usdValue(usdUnits(total) - usdUnits(previous)) : total - previous;
}
