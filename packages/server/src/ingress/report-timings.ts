import type { Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

/** First observed response per peer. Setup and user silence are not answer latency. */
export function firstResponses(events: Event[]) {
  const timings: {
    seq: number;
    time: string;
    clientGen: number;
    providerGen: number;
    latencyMs: number;
  }[] = [];
  let generation = '';
  let speaking = false;
  let playing = false;
  let end: number | undefined;
  let observed = false;
  for (const event of events) {
    const key = `${event.clientGen}:${event.providerGen}`;
    if (key !== generation) {
      generation = key;
      speaking = playing = observed = false;
      end = undefined;
    }
    const data = eventData(event);
    if (event.type === 'playback.activity') {
      if (data['speaking'] === false && speaking && !playing) end = Date.parse(event.time);
      speaking = data['speaking'] === true;
      if (speaking) end = undefined;
    }
    if (event.type !== 'playback.media_output') continue;
    playing = data['playing'] === true;
    if (!playing || observed) continue;
    observed = true;
    if (end === undefined) continue;
    const latencyMs = Date.parse(event.time) - end;
    if (latencyMs >= 0)
      timings.push({
        seq: event.seq,
        time: event.time,
        clientGen: event.clientGen,
        providerGen: event.providerGen,
        latencyMs,
      });
  }
  return timings;
}

export function slowFirstResponses(timings: ReturnType<typeof firstResponses>, limit: number) {
  return timings
    .filter((timing) => timing.latencyMs > limit)
    .map((timing) => ({
      check: 'slow_first_word',
      seq: timing.seq,
      detail: `${timing.latencyMs} ms from detected speech end to first WebRTC output.`,
    }));
}
