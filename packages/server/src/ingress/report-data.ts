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
          'callGen',
          'interruptionId',
          'responseId',
          'providerEventId',
          'eventId',
          'transportResult',
          'providerAcceptance',
          'instruction',
          'bytes',
          'accepted',
          'phase',
          'attemptId',
          'messageId',
          'attempts',
          'role',
          'reason',
          'state',
          'latencyMs',
          'details',
          'queueSamples',
          'sampleRate',
          'backlogFaults',
          'playing',
          'speaking',
          'rtcMutedOutputMs',
          'ducking',
          'duckProbability',
          'duckingDevices',
          'duckingAllowed',
          'duckingDeviceReason',
          'microphoneState',
          'microphoneReason',
          'deviceChangeReason',
          'previousDevice',
          'nextDevice',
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

/** Each restart is reported, including multiple tails after the same interruption. */
export function interruptedOutput(events: Event[]) {
  const findings: { check: string; seq: number; detail: string }[] = [];
  let speech: Event | undefined;
  let clear: Event | undefined;
  for (const e of events) {
    if (
      [
        'connection.client',
        'connection.provider',
        'provider.close_requested',
        'live.closed',
      ].includes(e.type)
    ) {
      speech = clear = undefined;
    }
    const d = eventData(e);
    if (e.type === 'playback.activity') {
      speech = d['speaking'] === true ? e : undefined;
      clear = undefined;
    }
    if (e.type === 'playback.clear' && d['reason'] === 'speech') clear = e;
    if (e.type !== 'playback.media_output' || d['playing'] !== true || !speech || !clear) continue;
    if (
      e.clientGen !== speech.clientGen ||
      e.providerGen !== speech.providerGen ||
      e.clientGen !== clear.clientGen ||
      e.providerGen !== clear.providerGen
    )
      continue;
    findings.push({
      check: 'output_during_interruption',
      seq: e.seq,
      detail: `Output after interruption while user speaks at ${e.time}, ${Date.parse(e.time) - Date.parse(clear.time)} ms after clear at ${clear.time} (speech at ${speech.time}).`,
    });
  }
  return findings;
}
