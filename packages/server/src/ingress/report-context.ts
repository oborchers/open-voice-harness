import type { Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

interface ContextGeneration {
  maximumUsageRatio: number | null;
  previous?: number;
  compression?: boolean;
}

/** A ratio drop is evidence of context reduction. Its cause is inferred from configuration. */
export function reportContext(events: Event[]) {
  const generations = new Map<number, ContextGeneration>();
  const reductions: {
    providerGen: number;
    seq: number;
    from: number;
    to: number;
    kind?: 'compression';
  }[] = [];
  let bridges = 0;
  let queuedBridges = 0;
  let transportAcceptedAppends = 0;
  for (const event of events) {
    if (event.type === 'context.bridge') {
      if (eventData(event)['queued'] === true) queuedBridges++;
      else bridges++;
    }
    if (event.type === 'live.injectSent') transportAcceptedAppends++;
    if (!['provider.opened', 'connection.provider', 'live.usage'].includes(event.type)) continue;
    const row = generations.get(event.providerGen) ?? { maximumUsageRatio: null };
    generations.set(event.providerGen, row);
    const data = eventData(event);
    if (event.type === 'provider.opened') row.compression = data['contextCompression'] === true;
    const ratio = contextRatio(data['contextUsageRatio']);
    if (ratio === undefined) continue;
    row.maximumUsageRatio = Math.max(row.maximumUsageRatio ?? 0, ratio);
    if (row.previous !== undefined && row.previous - ratio >= 0.2)
      reductions.push({
        providerGen: event.providerGen,
        seq: event.seq,
        from: row.previous,
        to: ratio,
        ...(row.compression ? { kind: 'compression' } : {}),
      });
    row.previous = ratio;
  }
  const measured = [...generations.values()].flatMap((row) =>
    row.maximumUsageRatio === null ? [] : [row.maximumUsageRatio],
  );
  return {
    maximumUsageRatio: measured.length ? Math.max(...measured) : null,
    bridges,
    queuedBridges,
    transportAcceptedAppends,
    omissions: contextOmissions(events),
    generations: [...generations].map(([providerGen, row]) => ({
      providerGen,
      maximumUsageRatio: row.maximumUsageRatio,
    })),
    observedContextReductions: reductions,
    possibleProviderSwitches: reductions.filter((reduction) => !reduction.kind).length,
    note: 'Ratio drops of at least 0.2 show context reduction. The compression label reflects active provider compression, inferred from usage. Other drops may indicate an internal engine switch but do not confirm one. Missing measurements are unknown.',
  };
}

function contextRatio(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

function contextOmissions(events: Event[]) {
  return events.flatMap((event) => {
    if (event.type !== 'live.contextOmitted') return [];
    const { id, omitted } = eventData(event);
    return typeof id === 'string' && typeof omitted === 'number'
      ? [{ providerGen: event.providerGen, seq: event.seq, id, omitted }]
      : [];
  });
}
