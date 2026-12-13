import type { AudioControl, Event } from '@ovh/core/contracts';
import { reportDefaults } from '@ovh/core';
import { eventData } from './report-data';
import { firstResponses } from './report-timings';

type Thresholds = typeof reportDefaults;
type Light = 'green' | 'yellow' | 'red' | 'unknown';
const fields = [
  'jitterBufferRequestedMs',
  'jitterBufferMs',
  'jitterBufferTargetMs',
  'concealmentRatio',
  'packetLossRatio',
  'jitterMs',
  'rttMs',
  'receiveBitrate',
  'sendBitrate',
  'erlDb',
  'erleDb',
  'iceConnectedMs',
  'firstAudioMs',
] as const;
type Field = (typeof fields)[number];
function light(field: Field, value: number, t: Thresholds): Light {
  if (field === 'jitterBufferMs' || field === 'jitterBufferTargetMs')
    return value > t.rtcJitterBufferMaxMs
      ? 'red'
      : value < t.rtcJitterBufferMinMs
        ? 'yellow'
        : 'green';
  const limits: Partial<Record<Field, number>> = {
    concealmentRatio: t.rtcConcealmentRatio,
    rttMs: t.rtcRttMs,
    iceConnectedMs: t.rtcIceConnectedMs,
  };
  if (field === 'rttMs' && t.rtcRttMs === 0) return 'unknown';
  if (field === 'packetLossRatio') return value > t.rtcPacketLossRatio ? 'red' : 'green';
  const limit = limits[field];
  return limit === undefined ? 'unknown' : value >= limit ? 'red' : 'green';
}
function worst(values: Light[]): Light {
  if (values.includes('red')) return 'red';
  if (values.includes('yellow')) return 'yellow';
  return values.includes('green') ? 'green' : 'unknown';
}
export function reportWebrtc(events: Event[], thresholds: Thresholds) {
  const samples = events.filter((e) => e.type === 'playback.webrtc_stats');
  const outliers: {
    seq: number;
    time: string;
    clientGen: number;
    providerGen: number;
    metric: Field;
    value: number;
    status: Light;
  }[] = [];
  const metrics = Object.fromEntries(
    fields.map((field) => {
      const values: number[] = [];
      const lights: Light[] = [];
      for (const event of observations(samples, field)) {
        const value = eventData(event)[field];
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        values.push(value);
        const status = light(field, value, thresholds);
        lights.push(status);
        if (status === 'red' || status === 'yellow')
          outliers.push({
            seq: event.seq,
            time: event.time,
            clientGen: event.clientGen,
            providerGen: event.providerGen,
            metric: field,
            value,
            status,
          });
      }
      return [
        field,
        {
          samples: values.length,
          min: values.length ? Math.min(...values) : null,
          mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
          max: values.length ? Math.max(...values) : null,
          status: worst(lights),
        },
      ];
    }),
  );
  const negotiation = negotiated(samples);
  return {
    samples: samples.length,
    output: reportOutput(events),
    firstResponses: firstResponses(events),
    status: overallStatus(metrics, thresholds),
    referenceNote: 'Referenz, nicht selbst gemessen',
    references: {
      jitterBufferMinMs: thresholds.rtcJitterBufferMinMs,
      jitterBufferMaxMs: thresholds.rtcJitterBufferMaxMs,
      concealmentRatio: thresholds.rtcConcealmentRatio,
      packetLossRatio: thresholds.rtcPacketLossRatio,
      rttMs: thresholds.rtcRttMs || null,
      iceConnectedMs: thresholds.rtcIceConnectedMs,
    },
    note: 'Interval statistics from browser reception. First audio means first positive received energy, not acoustic audibility. Unknown means missing data or no reference. Yellow jitter buffer is below the reference range. Means are arithmetic means of observed intervals; connection timings count once per generation. An otherwise green overall light stays unknown until every referenced metric has data. Profile references are applied at report time.',
    metrics,
    negotiation,
    outliers: outliers.sort((a, b) => a.seq - b.seq),
  };
}

function reportOutput(events: Event[]) {
  const peers = new Map<string, Extract<AudioControl, { type: 'receipt' }>['progress']>();
  for (const event of events) {
    if (event.type !== 'playback.receipt') continue;
    const progress = (event.data as Extract<AudioControl, { type: 'receipt' }>).progress;
    if (!progress?.evidence?.rtcSamples) continue;
    peers.set(`${event.clientGen}:${event.providerGen}:${progress.segment}`, progress);
  }
  if (!peers.size) return null;
  const peersWithSamples = [...peers.values()];
  return {
    received: peersWithSamples.reduce((total, p) => total + p.received, 0),
    rendered: peersWithSamples.reduce((total, p) => total + p.rendered, 0),
    discarded: peersWithSamples.reduce((total, p) => total + p.discarded, 0),
    concealed: peersWithSamples.reduce((total, p) => total + p.concealed, 0),
    note: 'Native receiver samples. Rendered and discarded estimate playout disposition from jitter-buffer emissions and the local playback state.',
  };
}

function negotiated(samples: Event[]) {
  return samples
    .filter((e) => typeof eventData(e)['opus'] === 'boolean')
    .map((e) => {
      const d = eventData(e);
      return {
        seq: e.seq,
        time: e.time,
        clientGen: e.clientGen,
        providerGen: e.providerGen,
        opus: d['opus'],
        fec: d['fec'],
        red: d['red'],
        transportCc: d['transportCc'],
      };
    })
    .filter(
      (e, i, all) =>
        all.findIndex(
          (other) => other.clientGen === e.clientGen && other.providerGen === e.providerGen,
        ) === i,
    );
}

/** Connection timings are one observation per generation, including older repeated controls. */
function observations(samples: Event[], field: Field): Event[] {
  if (field !== 'iceConnectedMs' && field !== 'firstAudioMs') return samples;
  const seen = new Set<string>();
  return samples.filter((event) => {
    const value = eventData(event)[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    const generation = `${event.clientGen}:${event.providerGen}`;
    if (seen.has(generation)) return false;
    seen.add(generation);
    return true;
  });
}
function overallStatus(metrics: Record<string, { status: Light }>, thresholds: Thresholds): Light {
  const referenced: Field[] = [
    'jitterBufferMs',
    'jitterBufferTargetMs',
    'concealmentRatio',
    'packetLossRatio',
    ...(thresholds.rtcRttMs === 0 ? [] : ['rttMs' as const]),
    'iceConnectedMs',
  ];
  const lights = referenced.map((field) => metrics[field]!.status);
  const status = worst(lights);
  return status === 'green' && lights.includes('unknown') ? 'unknown' : status;
}
