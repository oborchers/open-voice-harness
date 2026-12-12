import type { Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

/** A ratio drop is evidence of context reduction, not confirmation of an engine switch. */
export function reportContext(events: Event[]) {
  const generations = new Map<number, { maximumUsageRatio: number | null; previous?: number }>();
  const reductions: { providerGen: number; seq: number; from: number; to: number }[] = [];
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
    const ratio = eventData(event)['contextUsageRatio'];
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) continue;
    row.maximumUsageRatio = Math.max(row.maximumUsageRatio ?? 0, ratio);
    if (row.previous !== undefined && row.previous - ratio >= 0.2)
      reductions.push({
        providerGen: event.providerGen,
        seq: event.seq,
        from: row.previous,
        to: ratio,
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
    possibleProviderSwitches: reductions.length,
    note: 'Observed ratio drops of at least 0.2 within one provider generation may indicate an internal provider engine switch. They do not confirm a switch. Missing context measurements are unknown.',
  };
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
