import evidence from '../../docs/webrtc-metrics-evidence.json';
import { expect, test } from 'bun:test';
import { effectiveConfig, parseEvent, parseAudioControl } from '@ovh/core';
import type { JsonValue } from '@ovh/core/contracts';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { formatReport } from '../../packages/server/src/bootstrap/report';
const profile = effectiveConfig([], false).values.profile;
const sample = (seq: number, data: JsonValue) =>
  parseEvent({
    schemaVersion: 1,
    seq,
    time: `2026-12-11T12:00:0${seq}.000Z`,
    type: 'playback.webrtc_stats',
    sessionId: 'ses_00000000000000000000000000',
    clientGen: 1,
    providerGen: 1,
    source: 'browser',
    refs: [],
    data,
  });
test('synthetic concealment spike retains its wall time and reference light in both report forms', () => {
  const r = sessionReport(
    [
      sample(1, {
        concealmentRatio: 0.01,
        jitterBufferMs: 80,
        jitterBufferTargetMs: 90,
        rttMs: 20,
        packetLossRatio: 0,
        iceConnectedMs: 400,
        opus: true,
        fec: true,
        red: false,
        transportCc: true,
      }),
      sample(2, {
        concealmentRatio: 0.2,
        jitterBufferMs: 140,
        jitterBufferTargetMs: 120,
        rttMs: 70,
        packetLossRatio: 0.02,
        iceConnectedMs: 1200,
      }),
      sample(3, { concealmentRatio: 0.01, jitterBufferMs: 30, jitterBufferTargetMs: 40 }),
    ],
    profile,
  );
  expect(r.webrtc.status).toBe('red');
  expect(r.webrtc.metrics['concealmentRatio']).toMatchObject({
    min: 0.01,
    max: 0.2,
    samples: 3,
    status: 'red',
  });
  expect(r.webrtc.outliers).toContainEqual({
    seq: 2,
    time: '2026-12-11T12:00:02.000Z',
    clientGen: 1,
    providerGen: 1,
    metric: 'concealmentRatio',
    value: 0.2,
    status: 'red',
  });
  expect(formatReport(r)).toContain('2026-12-11T12:00:02.000Z #2 WebRTC red concealmentRatio=0.2');
  expect(formatReport(r)).toContain('Referenz, nicht selbst gemessen');
  expect(r.webrtc.negotiation).toHaveLength(1);
  expect(r.timeline[1]?.observations['jitterBufferTargetMs']).toBe(120);
});
test('missing observations and metrics without reference stay unknown; trusted profile overrides references', () => {
  expect(sessionReport([], profile).webrtc.metrics['rttMs']?.mean).toBeNull();
  const r = sessionReport(
    [sample(1, { jitterMs: 5, erlDb: -4, erleDb: 8, sendBitrate: 30000 })],
    profile,
  );
  expect(r.webrtc.status).toBe('unknown');
  expect(r.webrtc.metrics['erlDb']?.mean).toBe(-4);
  const custom = sessionReport(
    [
      sample(1, {
        rttMs: 70,
        concealmentRatio: 0.1,
        jitterBufferMs: 40,
        jitterBufferTargetMs: 40,
        packetLossRatio: 0.02,
        iceConnectedMs: 1200,
      }),
    ],
    {
      ...profile,
      report: {
        rtcRttMs: 80,
        rtcConcealmentRatio: 0.2,
        rtcJitterBufferMinMs: 20,
        rtcPacketLossRatio: 0.03,
        rtcIceConnectedMs: 1500,
      },
    },
  );
  expect(custom.webrtc.status).toBe('green');
  expect(sessionReport([sample(1, { jitterBufferMs: 40 })], profile).webrtc.status).toBe('yellow');
});

test('real silent provider controls pass the wire boundary and retain measured values with unknown unsupported fields', () => {
  const controls = evidence.controls.map(parseAudioControl);
  const r = sessionReport(
    controls.map((c, i) => sample(i + 1, JSON.parse(JSON.stringify(c)) as JsonValue)),
    profile,
  );
  expect(r.webrtc.samples).toBe(5);
  expect(r.webrtc.status).toBe('red');
  expect(r.webrtc.metrics['jitterBufferMs']?.samples).toBe(3);
  expect(r.webrtc.metrics['rttMs']?.min).toBe(131);
  expect(r.webrtc.metrics['firstAudioMs']?.mean).toBeNull();
  expect(r.webrtc.metrics['erlDb']?.mean).toBeNull();
  expect(r.webrtc.negotiation[0]).toMatchObject({
    opus: true,
    fec: true,
    red: false,
    transportCc: true,
  });
});

test('repeated connection timings produce one observation and one outlier per generation', () => {
  const events = Array.from({ length: 5 }, (_, i) =>
    sample(i + 1, { iceConnectedMs: 2400, firstAudioMs: 800 }),
  );
  const r = sessionReport(events, profile);
  expect(r.webrtc.outliers.filter((o) => o.metric === 'iceConnectedMs')).toHaveLength(1);
  expect(r.webrtc.outliers[0]).toMatchObject({ seq: 1, time: '2026-12-11T12:00:01.000Z' });
  expect(r.webrtc.metrics['iceConnectedMs']?.samples).toBe(1);
  expect(r.webrtc.metrics['firstAudioMs']?.samples).toBe(1);
  const next = { ...sample(6, { iceConnectedMs: 2500 }), providerGen: 2 };
  const reconnected = sessionReport([...events, next], profile);
  expect(reconnected.webrtc.outliers.filter((o) => o.metric === 'iceConnectedMs')).toHaveLength(2);
  expect(reconnected.webrtc.metrics['iceConnectedMs']?.samples).toBe(2);
  expect(
    sessionReport([sample(1, {}), sample(2, { iceConnectedMs: 400 })], profile).webrtc.metrics[
      'iceConnectedMs'
    ]?.samples,
  ).toBe(1);
});
test('overall green requires observations for every metric with a reference, not echo or first audio', () => {
  const complete = {
    jitterBufferMs: 80,
    jitterBufferTargetMs: 90,
    concealmentRatio: 0.01,
    packetLossRatio: 0,
    rttMs: 20,
    iceConnectedMs: 400,
  };
  expect(sessionReport([sample(1, complete)], profile).webrtc.status).toBe('green');
  for (const field of Object.keys(complete)) {
    const partial: Record<string, number> = { ...complete };
    delete partial[field];
    expect(sessionReport([sample(1, partial)], profile).webrtc.status).toBe('unknown');
  }
  expect(sessionReport([sample(1, { rttMs: 20 })], profile).webrtc.status).toBe('unknown');
  expect(sessionReport([sample(1, { rttMs: 70 })], profile).webrtc.status).toBe('red');
});
