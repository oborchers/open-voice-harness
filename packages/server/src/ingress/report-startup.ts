import type { CallStartMark, Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

type StartupPhase = {
  seq: number;
  clientGen: number;
  providerGen: number;
  time: string;
} & (
  | ({ source: 'browser'; receivedAt: string } & Omit<CallStartMark, 'atMs'>)
  | { source: 'server'; phase: string; parts?: number }
);

/** Source time and receipt time are kept apart because browser and server clocks can differ. */
export function reportStartup(events: Event[]) {
  const rtcGenerations = new Set(
    events.filter((event) => event.type === 'live.rtc.offer_requested').map((e) => e.providerGen),
  );
  const phases = events.flatMap<StartupPhase>((event) => {
    const data = eventData(event);
    const generation = {
      seq: event.seq,
      clientGen: event.clientGen,
      providerGen: event.providerGen,
    };
    if (event.type === 'playback.call_start') {
      const { atMs, ...mark } = data['mark'] as unknown as CallStartMark;
      return [
        {
          ...generation,
          ...mark,
          source: 'browser' as const,
          time: new Date(atMs).toISOString(),
          receivedAt: event.time,
        },
      ];
    }
    if (event.type === 'call.startup' || event.type === 'live.rtc.startup')
      return [
        {
          ...generation,
          source: 'server' as const,
          time: event.time,
          phase: String(data['phase']),
          ...(typeof data['parts'] === 'number' ? { parts: data['parts'] } : {}),
        },
      ];
    if (
      event.type === 'live.rtc.offer_requested' ||
      (event.type === 'live.ready' && rtcGenerations.has(event.providerGen))
    )
      return [
        {
          ...generation,
          source: 'server' as const,
          time: event.time,
          phase: event.type === 'live.ready' ? 'provider_ready' : 'offer_requested',
        },
      ];
    return [];
  });
  return {
    phases,
    note: 'Browser elapsed times are from the call click. Server timestamps use a separate clock. Provider creation uses the server project key with no separate token exchange. Instructions sent means accepted for transport. The ready tone marks scheduling on a running audio context. Missing phases are unknown, including on older calls.',
  };
}
