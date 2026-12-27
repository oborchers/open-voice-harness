import { expect, test } from 'bun:test';
import { operationTraceId } from '@ovh/core/contracts';
import { startTelemetry } from '../../packages/server/src/bootstrap/telemetry';
import { telemetryExporter } from '../../packages/server/src/platform/telemetry';
import type { TelemetrySpan } from '../../packages/server/src/platform/telemetry-wire';
import { traceWorld } from './trace-fixture';

type World = ReturnType<typeof traceWorld>;
type Ports = Parameters<typeof telemetryExporter>[2];
const config = { enabled: true, endpoint: 'http://127.0.0.1:4318' };
const secrets = { home: '/tmp/ovh-telemetry-fixture' };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Exports into an array. The queue and its limits are the exporter's own when ports are given. */
function collect(w: World, spans: TelemetrySpan[] = [], ports?: Ports) {
  let exporter: ReturnType<typeof telemetryExporter> | undefined;
  const handle = startTelemetry(w.store, config, secrets, () => {
    if (ports) return (exporter = telemetryExporter(config, secrets, ports));
    return {
      offer: (_signal, value) => spans.push(value as TelemetrySpan),
      loss: () => {
        throw new Error('nothing may be lost here');
      },
      snapshot: () => undefined as never,
      close: () => {},
    };
  })!;
  return { spans, close: () => handle.close(), exporter: () => exporter! };
}

const value = (span: TelemetrySpan, key: string) => {
  const found = span.attributes.find((attribute) => attribute.key === key)?.value;
  return found && 'stringValue' in found ? found.stringValue : undefined;
};
const of = (spans: TelemetrySpan[], operation: string) =>
  spans.filter((span) => value(span, 'ovh.operation.id') === operation);
const names = (spans: TelemetrySpan[]) => spans.map((span) => span.name);

test('a result that arrives after hangup and restart is in the trace of its call', async () => {
  const w = traceWorld();
  let telemetry = collect(w);
  try {
    await w.call();
    const { id } = await w.request('later');
    const other = (await w.request('later')).id;
    w.hangUp();
    telemetry.close();
    w.restart();
    telemetry = collect(w, telemetry.spans);
    await w.complete(id);
    await w.complete(other);
    await w.call('second');
    const reader = await w.request('answer', 'conversation_updates', { view: 'history' });
    w.deliver(reader.id);
    w.acknowledge([reader.id]);
    await settle();
    const own = of(telemetry.spans, id);
    for (const name of [
      'tool.requested',
      'tool.running',
      'mcp.dispatch',
      'tool.accepted',
      'task.completed',
      'message.queued',
      'model.accepted',
      'result.fetched',
    ])
      expect(names(own)).toContain(name);
    // The server's immediate answer is a receipt. Nothing calls it the end.
    expect(names(own)).not.toContain('tool.succeeded');
    expect(names(own).filter((name) => name === 'tool.accepted')).toHaveLength(1);
    expect(names(own).filter((name) => name === 'task.completed')).toHaveLength(1);
    expect(new Set(own.map((span) => span.traceId))).toEqual(new Set([operationTraceId(id)!]));
    expect(new Set(of(telemetry.spans, other).map((span) => span.traceId))).toEqual(
      new Set([operationTraceId(other)!]),
    );
    expect(operationTraceId(other)).not.toBe(operationTraceId(id));
    const fetched = own.find((span) => span.name === 'result.fetched')!;
    expect(value(fetched, 'ovh.fetch.operation.id')).toBe(reader.id);
    const stages = own.map((span) => value(span, 'ovh.stage'));
    for (const stage of ['sent', 'accepted', 'finished', 'queued', 'fetched', 'fetchedAccepted'])
      expect(stages).toContain(stage);
    expect(JSON.stringify(telemetry.spans)).not.toContain('CANARY');
  } finally {
    telemetry.close();
    w.close();
  }
});

test('a running call shows the handover, the attempt and the acceptance of each', async () => {
  const w = traceWorld();
  const telemetry = collect(w);
  try {
    await w.call();
    const { id } = await w.request('later');
    await w.complete(id);
    w.acknowledge();
    expect(w.announce()).toBe(true);
    w.acknowledge();
    const own = of(telemetry.spans, id);
    expect(own.map((span) => `${span.name} ${value(span, 'ovh.stage')}`).slice(-5)).toEqual([
      'message.queued queued',
      'result.handed_over context',
      'model.accepted contextAccepted',
      'delivery.attempted announced',
      'model.accepted announcementAccepted',
    ]);
    const attempt = own.find((span) => span.name === 'delivery.attempted')!;
    expect(value(attempt, 'ovh.message.id')).toBe(w.messageOf(id));
    expect(value(attempt, 'ovh.attempt.id')).toStartWith('att_');
  } finally {
    telemetry.close();
    w.close();
  }
});

test('an agent task stays in the trace of the call that submitted it, also after a restart', async () => {
  const w = traceWorld();
  let telemetry = collect(w);
  try {
    await w.call();
    const { id } = await w.request('answer', 'agent_submit', {});
    await settle();
    const task = w.store.records(w.sessionId).find((record) => record.id.startsWith('task_'))!.id;
    w.task(task, 'running', { backendSessionId: 'backend' });
    telemetry.close();
    w.restart();
    telemetry = collect(w, telemetry.spans);
    w.task(task, 'completed', { backendSessionId: 'backend' });
    const alone = w.id('task');
    w.task(alone, 'starting');
    await settle();
    const own = of(telemetry.spans, id).filter((span) => value(span, 'ovh.task.id') === task);
    expect(names(own)).toEqual(['task.submitted', 'task.running', 'task.completed']);
    expect(new Set(own.map((span) => span.traceId))).toEqual(new Set([operationTraceId(id)!]));
    // A task that no call submitted runs under its own ID.
    expect(of(telemetry.spans, alone).map((span) => span.traceId)).toEqual([
      operationTraceId(alone)!,
    ]);
    expect(JSON.stringify(telemetry.spans)).not.toContain('CANARY');
  } finally {
    telemetry.close();
    w.close();
  }
});

test('fifty tasks with two hundred polls each lose nothing to the polls', async () => {
  const w = traceWorld();
  const bodies: string[] = [];
  const telemetry = collect(w, [], {
    fetch: ((_url: string, init: RequestInit) => {
      bodies.push(init.body as string);
      return Promise.resolve(new Response('{}'));
    }) as typeof fetch,
    diagnostic: () => {},
  });
  try {
    const calls: string[] = [];
    for (let i = 0; i < 50; i++) {
      calls.push((await w.request('later')).id);
      await settle();
    }
    for (const id of calls) {
      const call = w.store.record(id)!;
      for (let poll = 1; poll <= 200; poll++) {
        w.store.recordEvent(w.sessionId, 'mcp.observation', {
          callId: id,
          phase: 'task',
          reason: 'response_received',
          delivery: 'responded',
        });
        const data = call.data as { remoteTask: Record<string, never> };
        w.store.putRecord({
          ...call,
          data: { ...data, remoteTask: { ...data.remoteTask, polls: poll } },
        } as typeof call);
      }
      await settle();
    }
    for (let i = 0; i < 20; i++) await settle();
    const exported = bodies.join('');
    expect(exported.match(/"tool\.accepted"/g)).toHaveLength(50);
    expect(telemetry.exporter().snapshot()).toMatchObject({
      dropped: 0,
      failed: 0,
      queuedRecords: 0,
    });
  } finally {
    telemetry.close();
    w.close();
  }
}, 30_000);

test.each([
  [
    'hangs',
    (signal: AbortSignal) =>
      new Promise<Response>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
      ),
    'failed',
  ],
  ['rejects a part', () => Response.json({ partialSuccess: { rejectedSpans: 1 } }), 'rejected'],
  ['is missing', () => Promise.reject(new Error('refused')), 'failed'],
] as const)('a receiver that %s leaves the task alone and counts the loss', async (...row) => {
  const [, reply, counter] = row;
  const w = traceWorld();
  const telemetry = collect(w, [], {
    fetch: ((_url: string, init: RequestInit) =>
      Promise.resolve(reply(init.signal!))) as typeof fetch,
    diagnostic: () => {},
    deadlineMs: 5,
  });
  try {
    await w.call();
    const { id } = await w.request('later');
    await w.complete(id);
    expect(w.store.record(id)).toMatchObject({
      state: 'succeeded',
      data: { remoteTask: { state: 'completed' } },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(telemetry.exporter().snapshot()[counter]).toBeGreaterThan(0);
  } finally {
    telemetry.close();
    w.close();
  }
});
