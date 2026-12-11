import type { Event } from '@ovh/core/contracts';
export function eventData(event: Event): { [key: string]: unknown } {
  const data = event.data;
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

/** Legacy browsers sent clear before activity. Only pair speech clears within 50 ms. */
export function speechCorrelatedStops(events: Event[]): Set<number> {
  const matched = new Set<number>();
  let next: Event | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === 'connection.client' || event.type === 'connection.provider')
      next = undefined;
    if (event.type === 'playback.activity' && eventData(event)['speaking'] === true) next = event;
    if (
      next &&
      event.type === 'playback.clear' &&
      eventData(event)['reason'] === 'speech' &&
      event.clientGen === next.clientGen &&
      event.providerGen === next.providerGen
    ) {
      const delay = Date.parse(next.time) - Date.parse(event.time);
      if (delay >= 0 && delay <= 50) matched.add(event.seq);
    }
  }
  return matched;
}

export function reportTimeline(events: Event[]) {
  return events.map((e) => ({
    seq: e.seq,
    time: e.time,
    refs: e.refs,
    type: e.type,
    clientGen: e.clientGen,
    providerGen: e.providerGen,
    observations: Object.fromEntries(
      Object.entries(eventData(e)).filter(([key]) =>
        [
          'role',
          'reason',
          'state',
          'latencyMs',
          'queueSamples',
          'sampleRate',
          'backlogFaults',
          'playing',
          'microphoneState',
          'microphoneReason',
          'rttMs',
          'jitterBufferRequestedMs',
          'jitterBufferMs',
          'jitterBufferTargetMs',
          'packetLossRatio',
          'jitterMs',
          'receiveBitrate',
          'sendBitrate',
          'erlDb',
          'erleDb',
          'iceConnectedMs',
          'intervalMs',
          'concealmentRatio',
          'firstAudioMs',
          'opus',
          'fec',
          'red',
          'transportCc',
          'seconds',
          'usdPerMinute',
        ].includes(key),
      ),
    ),
  }));
}
