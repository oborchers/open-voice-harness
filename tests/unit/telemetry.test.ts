import { expect, test } from 'bun:test';
import {
  telemetryEndpoint,
  telemetryExporter,
  telemetryLimits,
} from '../../packages/server/src/platform/telemetry';
import {
  telemetryBatch,
  telemetryRejected,
  type TelemetrySignal,
} from '../../packages/server/src/platform/telemetry-wire';
import { startTelemetry } from '../../packages/server/src/bootstrap/telemetry';
import { toolObservation } from '../../packages/server/src/bootstrap/telemetry-projection';
import { EffectGate, externalEnvelope } from '@ovh/core';
import { Tools, definition } from '@ovh/tools';
import type { Event, ToolBoundary } from '@ovh/core/contracts';
import { harness } from './helpers';
import { telemetryRecords } from '../telemetry-data';

const config = { enabled: true, endpoint: 'http://127.0.0.1:4318' };
const secrets = { home: '/tmp/ovh-telemetry-fixture' };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const http = (callback: (url: string, init: RequestInit) => Promise<Response>) =>
  callback as typeof fetch;
const operation = (n = 1) => `call_${String(n).padStart(26, '0')}`;

test('explicit opt-in is the only activation and endpoint errors never echo configuration', () => {
  expect(telemetryEndpoint({})).toBeUndefined();
  expect(telemetryEndpoint({ enabled: false, endpoint: 'bad' })).toBeUndefined();
  for (const endpoint of [
    undefined,
    'bad',
    'ftp://example.com',
    'http://example.com',
    'https://canary:secret@example.com',
    'https://example.com/?canary',
    'https://example.com/#canary',
  ]) {
    expect(() => telemetryEndpoint({ enabled: true, ...(endpoint ? { endpoint } : {}) })).toThrow(
      'Telemetry requires',
    );
  }
  expect(telemetryEndpoint({ enabled: true, endpoint: 'https://example.com/otlp/' })).toBe(
    'https://example.com/otlp',
  );
  expect(telemetryEndpoint({ enabled: true, endpoint: 'http://[::1]:4318' })).toBe(
    'http://[::1]:4318',
  );
  const exporter = telemetryExporter({}, secrets, {
    fetch: http(() => {
      throw new Error('must stay off');
    }),
  });
  exporter.offer('traces', {});
  exporter.close();
  expect(exporter.snapshot().inFlight).toBe(0);
});

for (const signal of ['traces', 'logs', 'metrics'] as const) {
  test(`standard ${signal} envelope and partial rejection`, async () => {
    const bodies: string[] = [];
    const diagnostic: string[] = [];
    const exporter = telemetryExporter(config, secrets, {
      fetch: http((_url, init) => {
        bodies.push(init.body as string);
        expect(init.redirect).toBe('manual');
        const field = {
          traces: 'rejectedSpans',
          logs: 'rejectedLogRecords',
          metrics: 'rejectedDataPoints',
        }[signal];
        return Promise.resolve(
          Response.json({ partialSuccess: { [field]: '1', errorMessage: 'canary' } }),
        );
      }),
      diagnostic: (line) => diagnostic.push(line),
    });
    const resource = { traces: 'resourceSpans', logs: 'resourceLogs', metrics: 'resourceMetrics' }[
      signal
    ];
    const scope = { traces: 'scopeSpans', logs: 'scopeLogs', metrics: 'scopeMetrics' }[signal];
    const items = { traces: 'spans', logs: 'logRecords', metrics: 'metrics' }[signal];
    exporter.offer(signal, telemetryRecords[signal]);
    await tick();
    expect(JSON.parse(bodies[0]!)).toEqual({
      [resource]: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'open-voice-harness' } }],
          },
          [scope]: [{ scope: { name: 'ovh.tools' }, [items]: [telemetryRecords[signal]] }],
        },
      ],
    });
    expect(exporter.snapshot()).toMatchObject({
      exported: 0,
      rejected: 1,
      failed: 0,
      queuedRecords: 0,
    });
    exporter.close();
    expect(diagnostic).toHaveLength(1);
    expect(diagnostic.join()).not.toContain('canary');
    expect(telemetryBatch(signal, [])).toContain(resource);
    expect(telemetryRejected({}, signal, 1)).toBe(0);
    expect(telemetryRejected({ partialSuccess: {} }, signal, 1)).toBe(0);
  });
}

test('malformed, oversize, non-success and redirect responses fail once with no echo or retry', async () => {
  const replies = [
    new Response(null),
    new Response(''),
    new Response('bad'),
    new Response('[]'),
    new Response('{}', { status: 503 }),
    new Response('{}', { status: 307, headers: { location: 'https://canary.example' } }),
    new Response('x'.repeat(4097)),
    Response.json({ partialSuccess: false }),
    Response.json({ partialSuccess: { rejectedSpans: 2 } }),
  ];
  let requests = 0;
  const log: string[] = [];
  const exporter = telemetryExporter(config, secrets, {
    fetch: http(() => {
      requests++;
      return Promise.resolve(replies.shift()!);
    }),
    diagnostic: (line) => log.push(line),
  });
  for (let i = 0; i < 9; i++) {
    exporter.offer('traces', {});
    await tick();
  }
  expect(requests).toBe(9);
  expect(exporter.snapshot()).toMatchObject({ exported: 2, failed: 7 });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(log).toHaveLength(1);
  exporter.close();
  expect(log.join()).not.toContain('canary');
  for (const value of [
    null,
    [],
    { partialSuccess: [] },
    { partialSuccess: { rejectedSpans: -1 } },
    { partialSuccess: { rejectedSpans: '9007199254740992' } },
    { partialSuccess: { rejectedSpans: { canary: 'value' } } },
  ]) {
    expect(() => telemetryRejected(value, 'traces', 1)).toThrow('Invalid OTLP');
  }
});

test('deadline covers a stalled body after headers, then another batch can succeed', async () => {
  let requests = 0;
  const exporter = telemetryExporter(config, secrets, {
    deadlineMs: 10,
    diagnostic: () => {},
    fetch: http((_url, init) => {
      requests++;
      if (requests > 1) return Promise.resolve(new Response('{}'));
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(stream) {
              init.signal!.addEventListener('abort', () => stream.error(new Error('canary')), {
                once: true,
              });
            },
          }),
        ),
      );
    }),
  });
  exporter.offer('traces', {});
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(exporter.snapshot()).toMatchObject({ inFlight: 0, failed: 1 });
  exporter.offer('traces', {});
  await tick();
  expect(exporter.snapshot()).toMatchObject({ inFlight: 0, exported: 1, failed: 1 });
  expect(requests).toBe(2);
  exporter.close();
});

test('one blocked request across signals, byte/count caps, and shutdown drops remain local', async () => {
  let requests = 0;
  const exporter = telemetryExporter(config, secrets, {
    fetch: http((_url, init) => {
      requests++;
      return new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new Error('canary')), { once: true }),
      );
    }),
    diagnostic: () => {},
  });
  exporter.offer('traces', {});
  await tick();
  for (let i = 0; i < 300; i++) exporter.offer(i % 2 ? 'logs' : 'metrics', { name: 'fixture' });
  expect(exporter.snapshot()).toMatchObject({ inFlight: 1, queuedRecords: 256, dropped: 44 });
  expect(exporter.snapshot().queuedBytes).toBeLessThanOrEqual(telemetryLimits.queuedBytes);
  expect(exporter.snapshot().inFlightBytes).toBeLessThanOrEqual(telemetryLimits.batchBytes);
  expect(requests).toBe(1);
  exporter.close();
  exporter.close();
  await tick();
  exporter.offer('traces', {});
  expect(exporter.snapshot()).toMatchObject({
    inFlight: 0,
    queuedRecords: 0,
    failed: 1,
    dropped: 300,
  });

  const bytes = telemetryExporter(config, secrets, {
    fetch: http(() => Promise.resolve(new Response('{}'))),
    diagnostic: () => {},
  });
  for (let i = 0; i < 20; i++) bytes.offer('traces', { name: 'x'.repeat(24000) });
  bytes.offer('traces', { name: 'x'.repeat(32768) });
  expect(bytes.snapshot().queuedRecords).toBe(10);
  expect(bytes.snapshot().dropped).toBe(11);
  await tick();
  await tick();
  expect(bytes.snapshot().exported).toBe(10);
  bytes.close();
});

test('credentials are resolved only by explicit reference, cached, bounded by deadline and never logged', async () => {
  for (const value of ['Bearer synthetic-canary', undefined, 'x'.repeat(8193)]) {
    let opens = 0;
    let requests = 0;
    const exporter = telemetryExporter(
      { ...config, authorization: { store: 'fixture', name: 'telemetry' } },
      {
        ...secrets,
        registry: new Map([
          [
            'fixture',
            {
              get: () => {
                opens++;
                return Promise.resolve(value);
              },
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
      {
        fetch: http((_url, init) => {
          requests++;
          expect(new Headers(init.headers).get('authorization')).toBe(value!);
          expect(init.body as string).not.toContain('canary');
          return Promise.resolve(new Response('{}'));
        }),
        diagnostic: () => {},
      },
    );
    exporter.offer('traces', {});
    await tick();
    exporter.offer('traces', {});
    await tick();
    expect(opens).toBe(1);
    expect(requests).toBe(value === 'Bearer synthetic-canary' ? 2 : 0);
    exporter.close();
  }
  let reads = 0;
  const exporter = telemetryExporter(
    { ...config, authorization: { store: 'fixture', name: 'telemetry' } },
    {
      ...secrets,
      registry: new Map([
        [
          'fixture',
          {
            get: () => {
              reads++;
              return new Promise<string>(() => {});
            },
            set: () => Promise.resolve(),
          },
        ],
      ]),
    },
    {
      deadlineMs: 10,
      diagnostic: () => {},
      fetch: http(() => {
        throw new Error('never send');
      }),
    },
  );
  exporter.offer('traces', {});
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(exporter.snapshot()).toMatchObject({ inFlight: 0, failed: 1 });
  expect(reads).toBe(1);
  exporter.close();
});

test('committed typed tool failure is correlated from request to outcome with no content export', async () => {
  const { store, ids } = harness();
  const session = store.create('/synthetic').id;
  let now = '2026-12-17T00:00:00.000Z';
  const spans: { signal: TelemetrySignal; record: object }[] = [];
  let exporter!: ReturnType<typeof telemetryExporter>;
  const create: typeof telemetryExporter = (cfg, opts) => {
    exporter = telemetryExporter(cfg, opts, {
      fetch: http(() => Promise.resolve(new Response('{}'))),
      diagnostic: () => {},
    });
    exporter.offer = (signal, record) => {
      spans.push({ signal, record });
    };
    return exporter;
  };
  const off = startTelemetry(store, undefined, secrets, () => {
    throw new Error('off');
  });
  expect(off).toBeUndefined();
  const close = startTelemetry(store, config, secrets, create)!;
  expect(startTelemetry(store, config, secrets, create)).toBe(close);
  const boundary: ToolBoundary = {
    now: () => now,
    next: () => ids.next('call'),
    event: (type, data) => store.recordEvent(session, type, data),
    envelope: (input) => externalEnvelope(store, session, input),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
  };
  const registry = new Tools(boundary);
  registry.register(definition('canary-secret-name', 'synthetic', {}), () => {
    now = '2026-12-17T00:00:00.125Z';
    throw new Error('canary-error');
  });
  const gate = new EffectGate({
    store,
    sessionId: session,
    identity: ids,
    executor: registry,
    boundary,
  });
  // Use Store's deterministic clock for persisted event duration.
  await gate.run({
    scope: 'typed',
    providerCallId: 'canary-provider',
    name: 'canary-secret-name',
    input: {},
    providerGen: 0,
  });
  const id = store.calls(session)[0]!.id;
  expect(spans.map(({ record }) => (record as { name: string }).name)).toEqual([
    'tool.requested',
    'tool.running',
    'tool.failed',
  ]);
  const serialized = JSON.stringify(spans);
  expect(serialized).toContain(id);
  expect(serialized).toContain('125');
  expect(serialized).toContain('text');
  expect(serialized).not.toContain('canary');
  const traceIds = spans.map(({ record }) => (record as { traceId: string }).traceId);
  expect(new Set(traceIds).size).toBe(1);
  expect(() =>
    store.transaction(() => {
      store.recordEvent(session, 'tool.requested', { id: operation(99), name: 'agent_list' });
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(spans).toHaveLength(3);
  const other = store.create('/other').id;
  store.recordEvent(other, 'runtime.failure', { id: operation(98), name: 'canary' });
  expect(spans).toHaveLength(3);
  close.close();
  store.recordEvent(session, 'tool.requested', { id: operation(99), name: 'agent_list' });
  expect(spans).toHaveLength(3);
  expect(exporter.snapshot().queuedRecords).toBe(0);
  store.close();
});

test('projection rejects arbitrary data and bounds correlations without assigning another conversation', () => {
  const { store } = harness();
  const session = store.create('/fixture').id;
  const data = (type: string, data: unknown, time = '2026-12-17T00:00:00Z') =>
    ({ type, data, time }) as Event;
  for (const event of [
    data('tool.bad', {}),
    data('other', {}),
    data('tool.failed', null),
    data('tool.failed', []),
    data('tool.failed', { id: 'canary', name: 'canary' }),
    data('tool.failed', { id: operation(), name: 3 }),
    data('tool.failed', { id: operation(), name: 'agent_list' }, 'bad'),
  ])
    expect(toolObservation(event)).toBeUndefined();
  expect(
    toolObservation(data('tool.failed', { id: operation(), name: 'agent_list', durationMs: -1 })),
  ).toMatchObject({ mode: 'unknown', tool: 'builtin' });
  const out: object[] = [];
  let losses = 0;
  const handle = startTelemetry(store, config, secrets, () => ({
    offer: (_signal, value) => out.push(value),
    loss: () => {
      losses++;
    },
    snapshot: () => ({
      exported: 0,
      dropped: 0,
      failed: 0,
      rejected: 0,
      queuedRecords: 0,
      queuedBytes: 0,
      inFlight: 0,
      inFlightBytes: 0,
    }),
    close: () => {},
  }))!;
  store.recordEvent(session, 'tool.failed', { id: operation(999), name: 'agent_list' });
  store.recordEvent(session, 'record.changed', {
    id: operation(998),
    state: 'requested',
    data: { name: 'agent_list', scope: 'live:test' },
  });
  for (let i = 0; i < 257; i++)
    store.recordEvent(session, 'tool.requested', { id: operation(i), name: 'agent_list' });
  expect(losses).toBe(2);
  expect(JSON.stringify(out[0])).toContain('false');
  expect(JSON.stringify(out[1])).toContain('voice');
  handle.close();
  store.close();
});

for (const outcome of [
  'timeout',
  'needs auth',
  'unavailable',
  'succeeded',
  'cancelled',
  'unknown',
  'denied',
] as const) {
  test(`actual gate and journal retain one ${outcome} terminal observation`, async () => {
    let ms = Date.parse('2026-12-17T00:00:00Z');
    const now = () => new Date(ms).toISOString();
    const { store, ids } = harness(undefined, { now });
    const session = store.create('/synthetic').id;
    const spans: {
      name: string;
      startTimeUnixNano: string;
      endTimeUnixNano: string;
      attributes: unknown[];
      status: { code: number };
    }[] = [];
    const handle = startTelemetry(store, config, secrets, () => ({
      offer: (_signal, value) => spans.push(value as (typeof spans)[number]),
      loss: () => {},
      snapshot: () => ({
        exported: 0,
        dropped: 0,
        failed: 0,
        rejected: 0,
        queuedRecords: 0,
        queuedBytes: 0,
        inFlight: 0,
        inFlightBytes: 0,
      }),
      close: () => {},
    }))!;
    const boundary: ToolBoundary = {
      now,
      next: () => ids.next('call'),
      event: (type, data) => store.recordEvent(session, type, data),
      envelope: (input) => externalEnvelope(store, session, input),
      before: () => Promise.resolve({ allowed: outcome !== 'denied', reason: 'canary' }),
    };
    const registry = new Tools(boundary);
    registry.register(definition('synthetic', 'Synthetic', {}), () => {
      ms += 125;
      return Promise.resolve(
        outcome === 'timeout'
          ? { timedOut: true }
          : outcome === 'succeeded'
            ? {}
            : { status: outcome },
      );
    });
    const gate = new EffectGate({
      store,
      sessionId: session,
      identity: ids,
      executor: registry,
      boundary,
    });
    await gate.run({
      scope: 'typed',
      providerCallId: 'synthetic',
      name: 'synthetic',
      input: {},
      providerGen: 0,
    });
    const end = outcome.replace(' ', '_');
    expect(spans.map((span) => span.name)).toEqual(
      outcome === 'denied'
        ? ['tool.requested', 'tool.denied']
        : ['tool.requested', 'tool.running', `tool.${end}`],
    );
    expect(String(store.calls(session)[0]!.state)).toBe(
      ['timeout', 'needs auth', 'unavailable'].includes(outcome) ? 'failed' : outcome,
    );
    const terminal = spans.at(-1)!;
    expect(terminal.status.code).toBe(
      ['timeout', 'needs auth', 'unavailable'].includes(outcome) ? 2 : 0,
    );
    expect(BigInt(terminal.endTimeUnixNano) - BigInt(terminal.startTimeUnixNano)).toBe(
      outcome === 'denied' ? 0n : 125000000n,
    );
    expect(JSON.stringify(spans)).not.toContain('canary');
    handle.close();
    store.close();
  });
}

test('only explicit typed scope is text and other invocation paths remain distinct', () => {
  for (const [scope, mode] of [
    ['typed', 'text'],
    ['http', 'http'],
    ['builtin', 'builtin'],
    ['live:synthetic', 'voice'],
    ['local', 'unknown'],
    ['', 'unknown'],
    ['typed:unexpected', 'unknown'],
  ] as const) {
    const value = toolObservation({
      type: 'record.changed',
      time: '2026-12-17T00:00:00Z',
      data: { id: operation(), state: 'requested', data: { name: 'agent_list', scope } },
    } as unknown as Event);
    expect(value?.mode).toBe(mode);
  }
});
