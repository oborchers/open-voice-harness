import evidence from '../../docs/webrtc-metrics-evidence.json';
import { expect, test } from 'bun:test';
import { effectiveConfig, parseEvent, parseAudioControl } from '@ovh/core';
import type { CallStartMark, JsonValue } from '@ovh/core/contracts';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { formatReport } from '../../packages/server/src/bootstrap/report';
const profile = effectiveConfig([], false).values.profile;
const sample = (seq: number, data: JsonValue, type = 'playback.webrtc_stats') =>
  parseEvent({
    schemaVersion: 1,
    seq,
    time: `2026-12-11T12:00:0${seq}.000Z`,
    type,
    sessionId: 'ses_00000000000000000000000000',
    clientGen: 1,
    providerGen: 1,
    source: 'browser',
    refs: [],
    data,
  });

test('startup reports browser time, server time and only observed connection phases', () => {
  const mark = {
    phase: 'ice_pair_selected',
    atMs: Date.parse('2026-12-11T12:00:03.250Z'),
    sinceClickMs: 1800,
    selectedPair: { local: { kind: 'relay', relayProtocol: 'tls' }, remote: { kind: 'host' } },
  } satisfies CallStartMark;
  const control = {
    type: 'call_start' as const,
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 0,
    mark,
  };
  expect(parseAudioControl(control)).toEqual(control);
  expect(() =>
    parseAudioControl({
      ...control,
      mark: {
        ...mark,
        selectedPair: { ...mark.selectedPair, local: { kind: 'relay', address: 'test' } },
      },
    }),
  ).toThrow();
  const result = sessionReport(
    [
      sample(1, {}, 'live.rtc.offer_requested'),
      sample(2, { phase: 'offer_received' }, 'call.startup'),
      sample(3, { phase: 'provider_request', parts: 2 }, 'live.rtc.startup'),
      sample(4, { mark }, 'playback.call_start'),
      sample(5, {}, 'live.ready'),
    ],
    profile,
  );
  expect(result.callStartup.phases.map(({ phase }) => phase)).toEqual([
    'offer_requested',
    'offer_received',
    'provider_request',
    'ice_pair_selected',
    'provider_ready',
  ]);
  expect(result.callStartup.phases[2]).toMatchObject({ source: 'server', parts: 2 });
  expect(result.callStartup.phases[3]).toMatchObject({
    source: 'browser',
    time: '2026-12-11T12:00:03.250Z',
    receivedAt: '2026-12-11T12:00:04.000Z',
    sinceClickMs: 1800,
    selectedPair: mark.selectedPair,
  });
  expect(formatReport(result)).toContain('"phase":"ice_pair_selected"');
  expect(formatReport(result)).not.toContain('ready_tone_started');
});

test('report shows receiver samples discarded while muted and counts each peer once', () => {
  // Receipts stored by earlier versions carry fields that always held one value.
  const storedBefore = {
    missing: 0,
    state: 'running',
    status: 'uncertain',
    evidence: {
      attribution: 'unknown',
      endConfirmed: false,
      deviceKnown: false,
      uninterrupted: false,
      rtcSamples: true,
    },
  };
  const receipt = (seq: number, segment: number, discarded: number) => ({
    ...sample(seq, {
      type: 'receipt',
      progress: {
        clientGen: 1,
        providerGen: 1,
        playbackEpoch: seq,
        segment,
        received: 4800,
        rendered: 4800 - discarded,
        discarded,
        concealed: 8,
        ...(seq === 3 ? storedBefore : { evidence: { rtcSamples: true } }),
      },
    }),
    type: 'playback.receipt',
  });
  const report = sessionReport(
    [receipt(1, 0, 0), receipt(2, 0, 1920), receipt(3, 1, 480)],
    profile,
  );
  expect(report.webrtc.output).toMatchObject({
    received: 9600,
    rendered: 7200,
    discarded: 2400,
    concealed: 16,
  });
  expect(formatReport(report)).toContain('"discarded":2400');
  expect(sessionReport([], profile).webrtc.output).toBeNull();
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
    iceConnectedMs: 400,
  };
  expect(sessionReport([sample(1, complete)], profile).webrtc.status).toBe('green');
  for (const field of Object.keys(complete)) {
    const partial: Record<string, number> = { ...complete };
    delete partial[field];
    expect(sessionReport([sample(1, partial)], profile).webrtc.status).toBe('unknown');
  }
  expect(sessionReport([sample(1, { rttMs: 20 })], profile).webrtc.status).toBe('unknown');
  expect(sessionReport([sample(1, { rttMs: 70 })], profile).webrtc.status).toBe('unknown');
});

test('public API RTT has no default reference but explicit profile limits still apply', () => {
  const r = sessionReport([sample(1, { rttMs: 132, firstAudioMs: 6553 })], profile);
  expect(r.webrtc.references.rttMs).toBeNull();
  expect(r.webrtc.metrics['rttMs']).toMatchObject({ mean: 132, status: 'unknown' });
  expect(r.findings).toEqual([]);
  const limited = sessionReport([sample(1, { rttMs: 401 })], {
    ...profile,
    report: { rtcRttMs: 200 },
  });
  expect(limited.webrtc.metrics['rttMs']?.status).toBe('red');
});

test('first response excludes setup and silence and uses detected speech end', () => {
  const activity = (seq: number, speaking: boolean) => ({
    ...sample(seq, { speaking }),
    type: 'playback.activity',
  });
  const output = (seq: number) => ({
    ...sample(seq, { playing: true }),
    type: 'playback.media_output',
  });
  const events = [
    activity(4, true),
    activity(6, false),
    output(7),
    sample(8, { firstAudioMs: 6553 }),
  ];
  const r = sessionReport(events, profile);
  expect(r.webrtc.firstResponses).toEqual([
    { seq: 7, time: events[2]!.time, clientGen: 1, providerGen: 1, latencyMs: 1000 },
  ]);
  expect(r.findings).toEqual([]);
  expect(sessionReport([output(7)], profile).webrtc.firstResponses).toEqual([]);
  const slow = sessionReport([activity(1, true), activity(2, false), output(6)], profile);
  expect(slow.findings.map(({ check, seq }) => ({ check, seq }))).toContainEqual({
    check: 'slow_first_word',
    seq: 6,
  });
});

test('first response resets at peer changes and does not infer a reply from ongoing output', () => {
  const row = (seq: number, type: string, data: JsonValue, providerGen = 1) => ({
    ...sample(seq, data),
    type,
    providerGen,
  });
  const events = [
    row(1, 'playback.media_output', { playing: true }),
    row(2, 'playback.activity', { speaking: true }),
    row(3, 'playback.activity', { speaking: false }),
    row(4, 'playback.media_output', { playing: false }),
    row(5, 'playback.media_output', { playing: true }),
    row(6, 'playback.activity', { speaking: true }, 2),
    row(7, 'playback.activity', { speaking: false }, 2),
    row(8, 'playback.media_output', { playing: true }, 2),
    row(9, 'playback.media_output', { playing: true }, 2),
  ];
  expect(sessionReport(events, profile).webrtc.firstResponses).toEqual([
    { seq: 8, time: events[7]!.time, clientGen: 1, providerGen: 2, latencyMs: 1000 },
  ]);
  expect(
    sessionReport(
      [
        row(1, 'playback.activity', { speaking: true }),
        row(2, 'playback.activity', { speaking: false }),
        row(3, 'playback.activity', { speaking: true }),
        row(4, 'playback.media_output', { playing: true }),
      ],
      profile,
    ).webrtc.firstResponses,
  ).toEqual([]);
});

test('device recovery diagnostics validate and remain visible in the report timeline without private labels', () => {
  const diagnostic = parseAudioControl({
    type: 'diagnostic',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 1,
    time: 100,
    microphoneState: 'on',
    deviceChangeReason: 'devicechange',
    previousDevice: 'audioinput',
    nextDevice: 'audioinput',
    duckingDevices: 'same_group',
    duckingAllowed: false,
    duckingDeviceReason: 'different_group',
  });
  const event = { ...sample(1, diagnostic as unknown as JsonValue), type: 'playback.diagnostic' };
  const report = sessionReport([event], profile);
  expect(report.timeline[0]?.observations).toMatchObject({
    deviceChangeReason: 'devicechange',
    previousDevice: 'audioinput',
    nextDevice: 'audioinput',
    duckingDevices: 'same_group',
    duckingAllowed: false,
    duckingDeviceReason: 'different_group',
  });
});
