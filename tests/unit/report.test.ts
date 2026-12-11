import { expect, test } from 'bun:test';
import { effectiveConfig, parseEvent } from '@ovh/core';
import type { Event, JsonValue } from '@ovh/core/contracts';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { eventData } from '../../packages/server/src/ingress/report-data';
import faulty from '../fixtures/report/faulty.json';
import healthy from '../fixtures/report/healthy.json';
import interrupted from '../fixtures/report/interrupted.json';

const profile = effectiveConfig([], false).values.profile;
function event(type: string, seconds = 0, data: JsonValue = {}, providerGen = 1): Event {
  return parseEvent({
    schemaVersion: 1,
    seq: Math.round(seconds * 1000) + 1,
    time: new Date(1760000000000 + seconds * 1000).toISOString(),
    type,
    sessionId: 'ses_00000000000000000000000000',
    clientGen: 1,
    providerGen,
    source: 'test',
    refs: [],
    data,
  });
}
const start = () => [event('connection.client'), event('connection.provider')];
const checks = (events: Event[], overrides = {}) =>
  sessionReport(events, { ...profile, report: overrides }).findings.map((f) => f.check);

test('owner-log excerpts detect restart output and persistent backlog; second listening test passes', () => {
  const failed = sessionReport(faulty.map(parseEvent), profile);
  expect(failed.status).toBe('FAIL');
  for (const check of ['unsolicited_output', 'sustained_backlog', 'missing_idle_close'])
    expect(failed.findings.map((f) => f.check)).toContain(check);
  const passed = sessionReport(healthy.map(parseEvent), profile);
  expect(passed.status).toBe('PASS');
  expect(passed.findings).toEqual([]);
  expect(passed.costs.providerSeconds).toBe(57);
  expect(passed.costs.liveEstimatedUsd).toBeNull();
  expect(passed.evidence.mediaOutput).toBe(true);
  expect(passed.timeline.length).toBe(healthy.length);
});
test('wake readiness and first output use separate configurable limits', () => {
  const events = [
    ...start(),
    event('wake.ready', 2, { latencyMs: 2001 }),
    event('wake.first_output', 4, { latencyMs: 3001 }),
  ];
  expect(checks(events)).toEqual(['slow_wake', 'slow_first_word']);
  expect(checks(events, { wakeReadyMs: 2001, firstWordMs: 3001 })).toEqual([]);
  expect(checks([...start(), event('playback.webrtc_stats', 3, { firstAudioMs: 4000 })])).toEqual(
    [],
  );
  expect(checks([...start(), event('wake.ready'), event('wake.first_output')])).toEqual([]);
});
test('fresh speech, provider user activity and spoken delivery allow output; silent context does not', () => {
  for (const input of [
    event('playback.activity', 1, { speaking: true }),
    event('live.userActivity', 1),
    event('live.transcript', 1, { role: 'user' }),
    event('live.injectAck', 1, { mode: 'spoken' }),
  ]) {
    expect(
      checks([
        ...start(),
        input,
        event('live.transcript', 2, { role: 'assistant' }),
        event('playback.media_output', 3, { playing: true }),
      ]),
    ).toEqual([]);
  }
  expect(
    checks([
      ...start(),
      event('live.injectAck', 1, { mode: 'silent' }),
      event('playback.media_output', 2, { playing: true }),
    ]),
  ).toEqual(['unsolicited_output']);
});
test('transient backlog, drained queue and new epochs do not accumulate a sustained fault', () => {
  const q = (s: number, samples: number, epoch = 1, rate = 24000) =>
    event('playback.diagnostic', s, {
      queueSamples: samples,
      sampleRate: rate,
      playbackEpoch: epoch,
    });
  expect(
    checks([
      ...start(),
      q(1, 24000),
      q(5, 24000),
      q(6, 0),
      q(7, 24000),
      q(11, 24000, 2),
      q(12, 24000, 2),
      q(13, 1, 2, 0),
    ]),
  ).toEqual([]);
  expect(checks([...start(), q(1, 24000), q(6, 24000)])).toEqual(['sustained_backlog']);
  expect(
    checks([
      ...start(),
      event('playback.diagnostic', 1, { queueSamples: 4 }),
      event('playback.diagnostic'),
    ]),
  ).toEqual([]);
});
test('idle and open-provider checks ignore busy work, close requests and old provider generations', () => {
  expect(checks([...start(), event('playback.diagnostic', 31)])).toEqual([
    'missing_idle_close',
    'inactive_open_provider',
  ]);
  expect(
    checks([
      ...start(),
      event('record.changed', 1, { id: 'call_one', state: 'running' }),
      event('playback.diagnostic', 31),
      event('record.changed', 32, { id: 'call_one', state: 'completed' }),
      event('provider.close_requested', 33),
      event('playback.diagnostic', 100),
    ]),
  ).toEqual([]);
  expect(
    checks([
      ...start(),
      event('playback.activity', 1, { speaking: true }),
      event('playback.diagnostic', 31),
      event('playback.activity', 32, { speaking: false }),
      event('live.closed', 33),
      event('playback.diagnostic', 100),
    ]),
  ).toEqual([]);
  expect(checks([...start(), event('live.transcript', 31, { role: 'assistant' }, 0)])).toEqual([]);
  expect(
    sessionReport([...start(), event('playback.diagnostic', 25)], {
      ...profile,
      idle: { policy: 'active' },
    }).findings,
  ).toEqual([]);
});
test('false stops correlate user speech and remain scoped to starts', () => {
  expect(checks([...start(), event('playback.clear', 2)])).toEqual(['false_stop']);
  expect(
    checks([
      ...start(),
      event('playback.activity', 1, { speaking: true }),
      event('playback.clear', 2),
    ]),
  ).toEqual([]);
});
test('costs deduplicate cumulative usage per generation and include summary charges', () => {
  const result = sessionReport(
    [
      ...start(),
      event('provider.opened', 0, { usdPerMinute: 0.06 }),
      event('live.usage', 1, { seconds: 10 }),
      event('live.usage', 2, { seconds: 9 }),
      event('live.closed', 3),
      event('live.usage', 4, { seconds: 20 }),
      event('connection.provider', 5, {}, 2),
      event('live.usage', 6, { seconds: 10 }, 2),
      event('summary.updated', 7, { usd: 0.01 }, 2),
    ],
    { ...profile, report: { liveUsdPerMinute: 0.06 } },
  );
  expect(result.costs.providerSeconds).toBe(30);
  expect(result.costs.liveEstimatedUsd).toBeCloseTo(0.03);
  expect(result.costs.summaryUsd).toBe(0.01);
  expect(sessionReport([], profile).sessionId).toBeNull();
  for (const data of [null, [], 'text']) expect(eventData(event('test', 0, data))).toEqual({});
});

test('manual and device stops are intentional; free provider connections have no paid-idle finding', () => {
  for (const reason of ['manual', 'device'])
    expect(checks([...start(), event('playback.clear', 2, { reason })])).toEqual([]);
  expect(
    checks([
      ...start(),
      event('provider.opened', 1, { usdPerMinute: 0 }),
      event('playback.diagnostic', 40),
    ]),
  ).toEqual(['missing_idle_close']);
});

test('ongoing speech prevents a false stop, and durable work before voice start remains busy', () => {
  expect(
    checks([
      ...start(),
      event('playback.activity', 1, { speaking: true }),
      event('playback.clear', 5),
    ]),
  ).toEqual([]);
  expect(
    checks([
      event('record.changed', 0, { id: 'call_prior', state: 'running' }, 0),
      ...start(),
      event('playback.diagnostic', 40),
    ]),
  ).toEqual([]);
  expect(
    sessionReport([...start(), event('provider.opened', 1, { usdPerMinute: 0.1 })], profile).costs
      .liveEstimatedUsd,
  ).toBeNull();
});

test('provider renewal and wake require fresh input or a spoken injection in the new generation', () => {
  const prior = [...start(), event('live.transcript', 1, { role: 'user' })];
  for (const boundary of [[], [event('idle.waking', 2)]]) {
    const renewed = [...prior, ...boundary, event('connection.provider', 2, {}, 2)];
    expect(checks([...renewed, event('live.transcript', 3, { role: 'assistant' }, 2)])).toEqual([
      'unsolicited_output',
    ]);
    expect(
      checks([
        ...renewed,
        event('live.injectAck', 3, { mode: 'spoken' }, 2),
        event('live.transcript', 4, { role: 'assistant' }, 2),
      ]),
    ).toEqual([]);
  }
});
test('an open quiet log tail is evaluated at injected report time and remains unconfirmed', () => {
  const events = [
    ...start(),
    event('provider.opened', 0, { usdPerMinute: 0.1 }),
    event('playback.activity', 1, { speaking: false }),
  ];
  const result = sessionReport(events, profile, { asOf: event('clock', 40).time });
  expect(result.findings.map((f) => f.check)).toEqual([
    'missing_idle_close',
    'inactive_open_provider',
  ]);
  expect(
    result.findings.every((f) => f.detail.includes('Unconfirmed after log end, 39.0 seconds')),
  ).toBe(true);
  expect(result.tail).toMatchObject({
    unobservedMs: 39000,
    providerState: 'open_unconfirmed',
    runtimeLiveness: 'unknown',
  });
  expect(
    sessionReport([...events, event('live.closed', 2)], profile, { asOf: event('clock', 40).time })
      .status,
  ).toBe('PASS');
  expect(
    sessionReport([...start(), event('playback.activity', 1, { speaking: true })], profile, {
      asOf: event('clock', 40).time,
    }).status,
  ).toBe('PASS');
  expect(sessionReport(events, profile, { asOf: event('clock', 2).time }).status).toBe('PASS');
  expect(() => sessionReport(events, profile, { asOf: 'invalid' })).toThrow('Invalid report time');
  expect(() => sessionReport(events, profile, { asOf: event('clock', 0).time })).toThrow(
    'precedes',
  );
});
test('model metadata rates require the same recorded model or a visible per-generation assumption', () => {
  const rate = { model: 'current-model', usdPerMinute: 0.06 };
  const events = [...start(), event('live.usage', 1, { seconds: 60 })];
  const assumed = sessionReport(events, profile, { metadataRate: rate }).costs;
  expect(assumed.liveEstimatedUsd).toBeCloseTo(0.06);
  expect(assumed.rateAssumptions).toMatchObject([{ providerGen: 1, model: 'current-model' }]);
  for (const [model, source] of [
    ['current-model', 'adapter_metadata'],
    ['different-model', 'assumed_model_rate'],
  ]) {
    const costs = sessionReport(
      [
        ...start(),
        event('provider.opened', 0, { model: model! }),
        event('live.usage', 1, { seconds: 60 }),
      ],
      profile,
      { metadataRate: rate },
    ).costs;
    expect(costs.generations[0]?.rateSource).toBe(source);
  }
  const recorded = sessionReport(
    [
      ...start(),
      event('provider.opened', 0, { usdPerMinute: 0.02 }),
      event('live.usage', 1, { seconds: 60 }),
    ],
    profile,
    { metadataRate: rate },
  ).costs;
  expect(recorded.rateAssumptions).toEqual([]);
  expect(recorded.liveEstimatedUsd).toBeCloseTo(0.02);
  expect(
    sessionReport(
      events,
      { ...profile, report: { liveUsdPerMinute: null } },
      { metadataRate: rate },
    ).costs.liveEstimatedUsd,
  ).toBeNull();
});

test('legacy clear-before-activity correlates only nearby speech in the same generations', () => {
  const clear = event('playback.clear', 2, { reason: 'speech' });
  const speech = event('playback.activity', 2.001, { speaking: true });
  expect(checks([...start(), clear, speech])).toEqual([]);
  for (const late of [
    { ...speech, time: event('x', 2.051).time },
    { ...speech, time: event('x', 1.999).time },
    { ...speech, clientGen: 2 },
    { ...speech, providerGen: 2 },
    { ...speech, data: { speaking: false } },
  ])
    expect(checks([...start(), clear, late])).toContain('false_stop');
  expect(checks([...start(), { ...clear, data: {} }, speech])).toContain('false_stop');
  expect(checks([...start(), clear, event('connection.client', 2.0005), speech])).toContain(
    'false_stop',
  );
});

test('owner interruption excerpts report every resumed output while speaking, including the late second tail', () => {
  const report = sessionReport([...start(), ...interrupted.map(parseEvent)], profile);
  const findings = report.findings.filter((f) => f.check === 'output_during_interruption');
  expect(findings.map((f) => f.seq)).toEqual([640, 903, 960]);
  expect(findings[0]!.detail).toContain('2026-12-11T20:41:29.072Z');
  expect(findings[0]!.detail).toContain('2026-12-11T20:41:28.102Z');
  expect(findings[1]!.detail).toContain('2026-12-11T20:41:52.323Z');
  expect(findings[2]!.detail).toContain('2026-12-11T20:41:57.849Z');
});
test('sustained muted received sound after speech end uses the report profile threshold', () => {
  const events = [...start(), event('playback.diagnostic', 10, { rtcMutedOutputMs: 5100 })];
  expect(checks(events)).toEqual(['sustained_muted_output']);
  expect(checks(events, { rtcMutedOutputSeconds: 6 })).toEqual([]);
});

test('interruption output checks require ongoing local speech and a speech clear in the same generations', () => {
  const speech = event('playback.activity', 1, { speaking: true });
  const clear = event('playback.clear', 2, { reason: 'speech' });
  const output = event('playback.media_output', 3, { playing: true });
  const failures = (events: Event[]) =>
    checks(events).filter((c) => c === 'output_during_interruption');
  for (const events of [
    [...start(), speech, output],
    [...start(), clear, output],
    [...start(), speech, { ...clear, data: { reason: 'manual' } }, output],
    [...start(), speech, clear, event('playback.activity', 2.5, { speaking: false }), output],
    [...start(), speech, clear, { ...output, clientGen: 2 }],
    [...start(), speech, clear, { ...output, providerGen: 2 }],
    [...start(), speech, { ...clear, clientGen: 2 }, output],
    [...start(), speech, { ...clear, providerGen: 2 }, output],
    [...start(), speech, clear, event('connection.client', 2.5), output],
    [...start(), speech, clear, event('connection.provider', 2.5), output],
    [...start(), speech, clear, event('live.closed', 2.5), output],
  ])
    expect(failures(events)).toEqual([]);
});
