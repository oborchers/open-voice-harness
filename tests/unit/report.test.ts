import { expect, test } from 'bun:test';
import { effectiveConfig, parseEvent } from '@ovh/core';
import type { Event, JsonValue } from '@ovh/core/contracts';
import { formatReport } from '../../packages/server/src/bootstrap/report';
import { sessionReport } from '../../packages/server/src/ingress/report';
import { eventData } from '../../packages/server/src/ingress/report-data';
import falseStopRelease from '../fixtures/report/false-stop-release.json';
import faulty from '../fixtures/report/faulty.json';
import healthy from '../fixtures/report/healthy.json';
import interrupted from '../fixtures/report/interrupted.json';

const defaults = effectiveConfig([], false).values.profile;
const profile = { ...defaults, idle: { ...defaults.idle, policy: 'auto' } };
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
    data:
      type === 'live.usage'
        ? {
            type: 'usage',
            providerGen,
            reporting: 'cumulative',
            estimate: false,
            ...(data as object),
          }
        : data,
  });
}
const start = () => [event('connection.client'), event('connection.provider')];
const checks = (events: Event[], overrides = {}) =>
  sessionReport(events, { ...profile, report: overrides }).findings.map((f) => f.check);

test('only repeated failures of the same tool trigger a repeated failure finding', () => {
  const log = [
    event('tool.requested', 1, { id: 'a', name: 'mcp_call', input: { name: 'peer__first' } }),
    event('tool.failed', 2, { id: 'a', name: 'mcp_call' }),
    event('tool.requested', 3, { id: 'b', name: 'mcp_call', input: { name: 'peer__second' } }),
    event('tool.failed', 4, { id: 'b', name: 'mcp_call' }),
    event('tool.denied', 5, { id: 'c', name: 'peer__first' }),
    event('tool.cancelled', 6, { id: 'd', name: 'peer__first' }),
    event('runtime.failure', 7, {
      category: 'provider',
      errorClass: 'exception',
      location: 'tool.result_delivery',
    }),
  ];
  expect(sessionReport(log, defaults).status).toBe('PASS');
  expect(
    sessionReport(log, defaults).findings.some(({ check }) => check === 'repeated_tool_failure'),
  ).toBe(false);
  const report = sessionReport(
    [...log, event('tool.timeout', 8, { id: 'e', name: 'peer__first' })],
    defaults,
  );
  expect(report.status).toBe('FAIL');
  expect(report.findings.filter(({ check }) => check === 'repeated_tool_failure')).toEqual([
    {
      check: 'repeated_tool_failure',
      seq: 8001,
      detail: 'The same tool failed 2 times (first failure at #2001).',
    },
  ]);
});

test('a successful call ends its tool failure streak', () => {
  const name = 'peer__first';
  const calls = [
    event('tool.failed', 1, { name }),
    event('tool.succeeded', 2, { name }),
    event('tool.failed', 3, { name }),
  ];
  expect(sessionReport(calls, defaults).status).toBe('PASS');
  expect(
    sessionReport(calls, defaults).findings.some(({ check }) => check === 'repeated_tool_failure'),
  ).toBe(false);
  const report = sessionReport(
    [...calls, event('tool.failed', 4, { name }), event('tool.succeeded', 5, { name })],
    defaults,
  );
  expect(report.findings.filter(({ check }) => check === 'repeated_tool_failure')).toEqual([
    {
      check: 'repeated_tool_failure',
      seq: 4001,
      detail: 'The same tool failed 2 times (first failure at #3001).',
    },
  ]);
});

test('an internal failure produces a finding even when no tool failure follows', () => {
  const report = sessionReport(
    [
      event('runtime.failure', 1, {
        category: 'internal',
        location: 'tool.execution',
        errorClass: 'schema',
        count: 3,
      }),
    ],
    defaults,
  );
  expect(report.status).toBe('FAIL');
  expect(report.findings).toEqual([
    {
      check: 'internal_error',
      seq: 1001,
      detail:
        'Open Voice Harness failure at tool.execution (schema) (3 occurrences in one minute).',
    },
  ]);
  expect(checks([event('server.error', 1)])).toEqual(['internal_error']);
});

test('owner-log excerpts detect restart output and idle failures without treating queue depth as delay', () => {
  const failed = sessionReport(faulty.map(parseEvent), profile);
  expect(failed.status).toBe('FAIL');
  expect(new Set(failed.findings.map((f) => f.check))).toEqual(
    new Set(['unsolicited_output', 'missing_idle_close']),
  );
  const passed = sessionReport(healthy.map(parseEvent), profile);
  expect(passed.status).toBe('PASS');
  expect(passed.findings).toEqual([]);
  expect(passed.costs.providerSeconds).toBe(57);
  expect(passed.costs.liveEstimatedUsd).toBeNull();
  expect(passed.evidence.mediaOutput).toBe(true);
  expect(passed.timeline.length).toBe(healthy.length);
});
test('one unavailable or unknown MCP action fails an otherwise healthy audio report', () => {
  const healthyLog = healthy.map(parseEvent);
  expect(sessionReport(healthyLog, profile).status).toBe('PASS');
  const last = healthyLog.at(-1)!;
  for (const [status, delivery] of [
    ['unavailable', 'not_sent'],
    ['unknown', 'unknown'],
  ] as const) {
    const observation = {
      ...last,
      seq: last.seq + 1,
      type: 'mcp.observation',
      data: {
        server: 'remote',
        transport: 'http',
        phase: 'call',
        callId: 'synthetic-call',
        previousState: 'unavailable',
        state: 'unavailable',
        reason: status === 'unavailable' ? 'not_sent' : 'unknown',
        delivery,
      },
    };
    const failed = {
      ...last,
      seq: last.seq + 2,
      type: `tool.${status}`,
      data: { id: 'synthetic-call', name: 'mcp_call' },
    };
    const result = sessionReport([...healthyLog, observation, failed], profile);
    expect(result.status).toBe('FAIL');
    expect(result.findings).toEqual([
      {
        check: 'tool_failure',
        seq: failed.seq,
        detail: `Tool ${status}; local dispatch evidence: ${delivery}. No remote delivery proof is implied.`,
      },
    ]);
    expect(result.toolFailures).toEqual([
      {
        seq: failed.seq,
        time: failed.time,
        status,
        delivery,
        affectsStatus: true,
        server: 'remote',
        reason: status === 'unavailable' ? 'not_sent' : 'unknown',
      },
    ]);
    expect(formatReport(result)).toContain(`"delivery":"${delivery}"`);
  }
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
test('Gemini-sized buffers and GPT-Live cadence report no delay while audio renders on time', () => {
  for (const queueSamples of [30865, 2880]) {
    const observations = Array.from({ length: 8 }, (_, s) =>
      event('playback.diagnostic', s, {
        time: s * 1000,
        queueSamples,
        sampleRate: 24000,
        playbackEpoch: 1,
        renderDelayMs: 0,
      }),
    );
    expect(checks([...start(), ...observations])).toEqual([]);
  }
});
test('sustained playback delay requires timed observations in the same playback epoch', () => {
  const observation = (time: number, renderDelayMs: number, playbackEpoch = 1) =>
    event('playback.diagnostic', 0, { time, renderDelayMs, playbackEpoch, queueSamples: 120 });
  expect(
    checks([
      ...start(),
      observation(1000, 700),
      observation(5000, 700),
      observation(6000, 0),
      observation(7000, 700),
      observation(11000, 700, 2),
      observation(12000, 700, 2),
      observation(0, 700, 2),
      observation(4000, 700, 2),
    ]),
  ).toEqual([]);
  const delayed = Array.from({ length: 6 }, (_, s) => observation(s * 1000, 700));
  expect(checks([...start(), ...delayed])).toEqual(['sustained_playback_delay']);
  expect(checks([...start(), ...delayed], { backlogMs: 700 })).toEqual([]);
  expect(
    checks([
      ...start(),
      event('playback.diagnostic', 1, { renderDelayMs: 800 }),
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
  expect(
    checks([
      ...start(),
      event('playback.activity', 1, { speaking: true }),
      event('playback.clear', 2, { reason: 'speech' }),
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
      event('playback.clear', 5, { reason: 'speech' }),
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

test('a speech stop requires speech evidence observed before the clear', () => {
  const clear = event('playback.clear', 2, { reason: 'speech' });
  const speech = event('playback.activity', 2.001, { speaking: true });
  expect(checks([...start(), clear, speech])).toEqual(['false_stop']);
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

test('both hearing-test mute failures are found, including counter resets and missing transcripts', () => {
  const report = sessionReport(falseStopRelease.map(parseEvent), profile);
  expect(report.status).toBe('FAIL');
  const muted = report.findings.filter((f) => f.check === 'sustained_muted_output');
  expect(muted).toHaveLength(2);
  expect(muted[0]!.seq).toBe(258);
  expect(muted[1]!.seq).toBe(611);
  expect(
    report.findings.filter((f) => f.check === 'stop_without_user_transcript').map((f) => f.seq),
  ).toEqual([164]);
});

test('each unconfirmed duck is counted, with confirmation and generation boundaries respected', () => {
  const report = sessionReport(
    [
      ...start(),
      event('playback.diagnostic', 1, { ducking: true, duckProbability: 0.6 }),
      event('playback.diagnostic', 1.1, { ducking: false, duckProbability: 0.1 }),
      event('playback.diagnostic', 2, { ducking: true, duckProbability: 0.55 }),
      event('playback.diagnostic', 7, {}),
      event('playback.diagnostic', 8, { ducking: true }),
      event('live.transcript', 9, { role: 'user' }),
      event('playback.diagnostic', 10, { ducking: true }),
      event('connection.provider', 11, {}, 2),
      event('live.transcript', 20, { role: 'user' }, 2),
    ],
    profile,
  );
  expect(
    report.information.filter((f) => f.check === 'duck_without_user_transcript').map((f) => f.seq),
  ).toEqual([1001, 2001, 10001]);
  expect(report.status).toBe('PASS');
  expect(report.timeline[2]!.observations).toMatchObject({ ducking: true, duckProbability: 0.6 });
});

test('audible output and manual clear reset muted accumulation', () => {
  const report = sessionReport(
    [
      ...start(),
      event('playback.diagnostic', 2, { rtcMutedOutputMs: 2000 }),
      event('playback.media_output', 3, { playing: true }),
      event('playback.diagnostic', 5, { rtcMutedOutputMs: 2000 }),
      event('playback.clear', 6, { reason: 'manual' }),
      event('playback.diagnostic', 8, { rtcMutedOutputMs: 2000 }),
    ],
    profile,
  );
  expect(report.findings.filter((f) => f.check === 'sustained_muted_output')).toEqual([]);
});

test('seven-second interruption waits for local speech end and its transcript', () => {
  const events = [
    ...start(),
    event('playback.activity', 1, { speaking: true }),
    event('playback.diagnostic', 1.01, { ducking: true }),
    event('playback.clear', 1.02, { reason: 'speech' }),
    event('playback.diagnostic', 6, {}),
    event('playback.activity', 8, { speaking: false }),
  ];
  expect(checks([...events, event('playback.diagnostic', 12.9, {})])).toEqual([]);
  const report = sessionReport(
    [
      ...events,
      event('live.transcript', 9, { role: 'user' }),
      event('provider.close_requested', 10),
    ],
    profile,
  );
  expect(report.status).toBe('PASS');
  expect(report.information).toEqual([]);
  expect(
    checks([
      ...events,
      event('playback.diagnostic', 13, {}),
      event('live.transcript', 14, { role: 'user' }),
    ]),
  ).toEqual(['stop_without_user_transcript']);
});

test('unconfirmed stops at session end fail, while cough ducks are informational', () => {
  for (const end of [
    event('provider.close_requested', 2),
    event('live.closed', 2),
    event('session.voice', 2, { state: 'detached' }),
  ]) {
    const report = sessionReport(
      [
        ...start(),
        event('playback.activity', 1, { speaking: true }),
        event('playback.clear', 1.1, { reason: 'speech' }),
        end,
      ],
      profile,
    );
    expect(report.findings.map((f) => f.check)).toContain('stop_without_user_transcript');
  }
  const cough = sessionReport(
    [
      ...start(),
      event('playback.diagnostic', 1, { ducking: true }),
      event('playback.diagnostic', 1.1, { ducking: false }),
      event('session.voice', 2, { state: 'attached' }),
      event('session.voice', 3, { state: 'detached' }),
    ],
    profile,
  );
  expect(cough.status).toBe('PASS');
  expect(cough.information.map((f) => f.check)).toEqual(['duck_without_user_transcript']);
  expect(formatReport(cough)).toContain('INFO duck_without_user_transcript');
  expect(formatReport(cough)).not.toContain('FAIL');
});

test('a new stop reports the previous unconfirmed stop without prematurely counting its duck', () => {
  const report = sessionReport(
    [
      ...start(),
      event('playback.activity', 1, { speaking: true }),
      event('playback.diagnostic', 1.01, { ducking: true }),
      event('playback.clear', 1.02, { reason: 'speech' }),
      event('playback.clear', 2, { reason: 'speech' }),
      event('live.transcript', 3, { role: 'user' }),
    ],
    profile,
  );
  expect(
    report.findings.filter((f) => f.check === 'stop_without_user_transcript').map((f) => f.seq),
  ).toEqual([1021]);
  expect(report.information).toEqual([]);
});

test('default active silence and its safety closure are expected, including profiles without idle settings', () => {
  const events = [
    ...start(),
    event('playback.media_output', 30, { playing: false }),
    event('provider.close_requested', 600, { reason: 'silence_timeout' }),
    event('live.closed', 600, { reason: 'silence_timeout' }),
  ];
  for (const idle of [undefined, defaults.idle]) {
    const { idle: omitted, ...base } = defaults;
    void omitted;
    expect(sessionReport(events, { ...base, ...(idle ? { idle } : {}) }).status).toBe('PASS');
  }
});

test('context report retains per-generation maxima and labels large drops as observations', () => {
  const events = [
    ...start(),
    event('live.usage', 1, { contextUsageRatio: 0.81 }),
    event('live.usage', 2, { contextUsageRatio: 0.95 }),
    event('context.bridge', 3),
    event('live.usage', 4, { contextUsageRatio: 0.9 }),
    event('live.usage', 5, { contextUsageRatio: 0.4 }),
    event('live.usage', 6, { seconds: 10 }),
    event('connection.provider', 7, {}, 2),
    event('live.usage', 8, { contextUsageRatio: 0.2 }, 2),
    event('live.usage', 9, { contextUsageRatio: 0.25 }, 2),
    event('live.usage', 10, { contextUsageRatio: -1 }, 2),
    event('live.usage', 11, { contextUsageRatio: 1.5 }, 2),
    event('connection.provider', 12, {}, 3),
    event('context.bridge', 13, { queued: true }, 3),
    event('live.injectSent', 14, { ids: ['bridge'], mode: 'silent' }, 3),
    event('live.contextOmitted', 15, { id: 'startup', omitted: 7 }, 3),
  ];
  const result = sessionReport(events, profile);
  expect(result.context).toMatchObject({
    maximumUsageRatio: 0.95,
    bridges: 1,
    queuedBridges: 1,
    transportAcceptedAppends: 1,
    possibleProviderSwitches: 1,
    omissions: [{ providerGen: 3, id: 'startup', omitted: 7 }],
    generations: [
      { providerGen: 1, maximumUsageRatio: 0.95 },
      { providerGen: 2, maximumUsageRatio: 0.25 },
      { providerGen: 3, maximumUsageRatio: null },
    ],
    observedContextReductions: [{ providerGen: 1, from: 0.9, to: 0.4 }],
  });
  expect(result.context.note).toContain('do not confirm');
  expect(formatReport(result)).toContain('Context:');
  expect(sessionReport([], profile).context.maximumUsageRatio).toBeNull();
  expect(
    sessionReport([event('live.usage', 1, { contextUsageRatio: 'unknown' })], profile).context
      .maximumUsageRatio,
  ).toBeNull();
});

test('report records same-generation renewal and labels a prompt ratio drop with compression enabled', () => {
  const renewal = {
    type: 'transportRenewed',
    providerGen: 1,
    reason: 'transport_closed',
    closeCode: 1008,
  };
  const events = [
    ...start(),
    event('provider.opened', 0, { contextCompression: true }),
    event('live.usage', 1, { contextUsageRatio: 0.81 }),
    event('live.transportRenewed', 2, { ...renewal, phase: 'started', droppedInputMs: 0 }),
    event('live.transportRenewed', 3, { ...renewal, phase: 'completed', droppedInputMs: 40 }),
    event('live.usage', 4, { contextUsageRatio: 0.41 }),
  ];
  const report = sessionReport(events, profile);
  expect(report.transportRenewals).toMatchObject([
    { ...renewal, phase: 'started', droppedInputMs: 0 },
    { ...renewal, phase: 'completed', droppedInputMs: 40 },
  ]);
  expect(report.context).toMatchObject({
    observedContextReductions: [{ providerGen: 1, from: 0.81, to: 0.41, kind: 'compression' }],
    possibleProviderSwitches: 0,
  });
  expect(formatReport(report)).toContain('Transport renewals:');
});

test('session report exposes the latest builtin task context and compaction metrics once', () => {
  const usage = {
    contextWindowTokens: 1000,
    inputTokens: 600,
    outputTokens: 20,
    contextUsageRatio: 0.62,
    totalTokens: 5000,
    prunedOutputs: 4,
    compactions: 1,
  };
  const record = { id: 'task_measured', state: 'running', data: { usage } };
  const report = sessionReport(
    [
      event('other', 0, record),
      event('record.changed', 1, { id: 'call_effect', data: { usage } }),
      event('record.changed', 2, { id: 'task_without_metrics', data: [] }),
      event('record.changed', 3, record),
      event('record.changed', 4, {
        ...record,
        state: 'completed',
        data: { usage: { ...usage, contextUsageRatio: 0.3, compactions: 2 } },
      }),
    ],
    profile,
  );
  expect(report.builtinTasks).toEqual([
    {
      taskId: 'task_measured',
      state: 'completed',
      usage: { ...usage, contextUsageRatio: 0.3, compactions: 2 },
    },
  ]);
  expect(formatReport(report)).toContain('Builtin task task_measured (completed)');
  expect(formatReport(report)).toContain('"compactions":2');
  expect(formatReport(report)).toContain('"contextUsageRatio":0.3');
});

test('report displays linked stop and transport evidence while released stops are informational', () => {
  const interruptionId = 'stop_1_1_2';
  const report = sessionReport(
    [
      ...start(),
      event('playback.clear', 1, { reason: 'speech' }),
      event('live.interruption', 1.1, { interruptionId, responseId: null, phase: 'stopped' }),
      event('playback.interruption_released', 1.2),
      event('live.interruption', 1.3, { interruptionId, phase: 'released' }),
      event('live.steerResult', 2, {
        interruptionId: 'stop_1_1_3',
        responseId: 'answer',
        eventId: 'steer_1',
        instruction: 'Stop.',
        bytes: 5,
        transportResult: 'rejected',
        providerAcceptance: 'unknown',
      }),
      event('live.closed', 3),
    ],
    profile,
  );
  expect(report.findings.filter((item) => item.check === 'stop_without_user_transcript')).toEqual(
    [],
  );
  expect(report.information.map((item) => item.check)).toContain('stop_released');
  expect(
    report.timeline.find((item) => item.type === 'live.steerResult')?.observations,
  ).toMatchObject({
    interruptionId: 'stop_1_1_3',
    responseId: 'answer',
    eventId: 'steer_1',
    transportResult: 'rejected',
    providerAcceptance: 'unknown',
    bytes: 5,
  });
  const formatted = formatReport(report);
  for (const text of ['stop_1_1_2', 'answer', 'steer_1', 'rejected', 'unknown', 'stop_released'])
    expect(formatted).toContain(text);
});

test('normalized token deltas aggregate per generation and mark missing final usage', () => {
  const usage = (seconds: number, providerGen: number, estimatedUsd: number) =>
    event(
      'live.usage',
      seconds,
      {
        reporting: 'delta',
        estimate: true,
        estimatedUsd,
        tokens: { input: { text: 10, audio: 2 }, output: { text: 20, audio: 3 }, thoughts: 1 },
      },
      providerGen,
    );
  const costs = sessionReport(
    [usage(0, 1, 0.01), usage(1, 1, 0.02), usage(2, 2, 0.04)],
    defaults,
  ).costs;
  expect(costs.liveEstimatedUsd).toBeCloseTo(0.07);
  expect(costs.generations.map((g) => g.estimatedUsd)).toEqual([0.03, 0.04]);
  expect(costs.generations[0]).toMatchObject({
    rateSource: 'reported_usage',
    usageKnown: true,
    finalUsage: false,
    tokens: { input: { text: 20, audio: 4 }, output: { text: 40, audio: 6 }, thoughts: 2 },
  });
  const missing = sessionReport([event('live.usage', 0)], defaults).costs;
  expect(missing.liveEstimatedUsd).toBeNull();
});

test('recorded adapter, model and price version survive a profile switch in the report', () => {
  const costs = sessionReport(
    [
      event('provider.opened', 0, {
        adapter: 'gpt-live',
        model: 'gpt-live-1.1',
        priceVersion: '2026-12-11',
        usdPerMinute: 0.05,
      }),
      event('live.usage', 15, { seconds: 15 }),
      event('live.usage', 60, { seconds: 60, final: true }),
      event('provider.opened', 61, { adapter: 'echo', model: 'synthetic', usdPerMinute: null }, 2),
      event('live.usage', 90, { seconds: 30 }, 2),
      event('provider.opened', 91, { adapter: 'another-adapter', usdPerMinute: null }, 3),
      event(
        'live.usage',
        92,
        {
          estimatedUsd: 0.25,
          estimate: true,
          tokens: { input: { text: 0, audio: 0 }, output: { text: 200, audio: 0 }, thoughts: 0 },
        },
        3,
      ),
    ],
    defaults,
    { asOf: '2026-12-12T00:00:00.000Z', metadataRate: { model: 'current-model', usdPerMinute: 9 } },
  ).costs;
  expect(costs.generations).toMatchObject([
    {
      adapter: 'gpt-live',
      model: 'gpt-live-1.1',
      priceVersion: '2026-12-11',
      finalUsage: true,
      rateSource: 'recorded',
      estimatedUsd: 0.05,
    },
    { adapter: 'echo', rateSource: 'unknown', estimatedUsd: null },
    {
      adapter: 'another-adapter',
      rateSource: 'reported_usage',
      estimatedUsd: 0.25,
      tokens: { output: { text: 200 } },
    },
  ]);
  expect(costs.rateAssumptions).toEqual([]);
});

test('generic costs accept duration deltas, cumulative token totals and zero-cost adapters', () => {
  const tokens = { input: { text: 10, audio: 2 }, output: { text: 20, audio: 3 }, thoughts: 1 };
  const costs = sessionReport(
    [
      event('provider.opened', 0, { adapter: 'timed', usageUnit: 'seconds', usdPerMinute: 6 }),
      event('live.usage', 1, { seconds: 2, reporting: 'delta' }),
      event('live.usage', 2, { seconds: 4, reporting: 'delta', final: true }),
      event(
        'provider.opened',
        3,
        { adapter: 'measured', usageUnit: 'tokens', usdPerMinute: null },
        2,
      ),
      event('live.usage', 4, { tokens, estimatedUsd: 1 }, 2),
      event('live.usage', 5, { tokens, estimatedUsd: 1, final: true }, 2),
      event('provider.opened', 6, { adapter: 'offline', usageUnit: 'none', usdPerMinute: 0 }, 3),
    ],
    defaults,
  ).costs;
  expect(costs.providerSeconds).toBe(6);
  expect(costs.liveEstimatedUsd).toBeCloseTo(1.6);
  expect(costs.generations).toMatchObject([
    { providerGen: 1, seconds: 6, finalUsage: true },
    { providerGen: 2, tokens, estimatedUsd: 1, finalUsage: true },
    { providerGen: 3, estimatedUsd: 0, finalUsage: false },
  ]);
});
