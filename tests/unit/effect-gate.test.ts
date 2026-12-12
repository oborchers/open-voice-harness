import { expect, test } from 'bun:test';
import { EffectGate, externalEnvelope } from '@ovh/core';
import { Tools, definition } from '@ovh/tools';
import type { JsonValue, ToolBoundary } from '@ovh/core/contracts';
import { harness } from './helpers';
import { rejects } from '../rejections';

function setup(before?: ToolBoundary['before']) {
  const { store, ids } = harness();
  const sessionId = store.create('/test').id;
  const sequence: string[] = [];
  store.subscribe((event) => {
    if (event.type === 'record.changed') sequence.push((event.data as { state: string }).state);
    else if (event.type.startsWith('tool.')) sequence.push(event.type);
  });
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(store, sessionId, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    event: (type, data) => store.recordEvent(sessionId, type, data),
    before:
      before ??
      (() => {
        sequence.push('pre_tool');
        return Promise.resolve({ allowed: true, reason: '' });
      }),
  };
  const registry = new Tools(boundary);
  const gate = new EffectGate({ store, sessionId, identity: ids, executor: registry, boundary });
  const request = {
    scope: 'local',
    providerCallId: 'provider_call',
    providerGen: 1,
    name: 'effect',
    input: {},
  };
  registry.register(definition('effect', 'One effect', {}), () => {
    sequence.push('handler');
    return Promise.resolve('done');
  });
  return { gate, registry, sequence, store, sessionId, request, boundary, ids };
}

test('core effect gate preserves prepare, running, pre_tool, handler, finish without a live adapter', async () => {
  const h = setup();
  const result = await h.gate.run(h.request);
  expect(h.sequence).toEqual([
    'requested',
    'running',
    'tool.requested',
    'pre_tool',
    'tool.running',
    'handler',
    'tool.succeeded',
    'succeeded',
  ]);
  expect(result?.id).toBe(h.store.calls(h.sessionId)[0]?.id);
  expect(await h.gate.run(h.request)).toEqual(result);
  expect(h.sequence.filter((step) => step === 'handler')).toHaveLength(1);
  const conflict = await h.gate.run({ ...h.request, input: { changed: true } });
  expect(JSON.parse(conflict!.text)).toEqual({
    status: 'failed',
    error: 'Call correlation conflict',
  });
  h.store.close();
});

test('core gate commits denial without an effect and maps unavailable and invalid calls to failed journal state', async () => {
  const h = setup(() => Promise.resolve({ allowed: false, reason: 'denied' }));
  expect(JSON.parse((await h.gate.run(h.request))!.text)).toMatchObject({ status: 'denied' });
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('denied');
  expect(h.sequence).not.toContain('handler');
  for (const [providerCallId, name, input, status] of [
    ['missing', 'absent', {}, 'unavailable'],
    ['invalid', 'effect', { extra: true }, 'failed'],
  ] as const) {
    expect(
      JSON.parse(
        (await h.gate.run({ scope: 'local', providerCallId, providerGen: 1, name, input }))!.text,
      ),
    ).toMatchObject({ status });
    expect(h.store.calls(h.sessionId).at(-1)?.state).toBe('failed');
  }
  h.store.close();
});

test('core gate interrupt during pre_tool keeps unknown and never executes or retries the handler', async () => {
  let allow!: (value: { allowed: boolean; reason: string }) => void;
  const h = setup(
    () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  );
  const running = h.gate.run(h.request);
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('running');
  expect(await h.gate.run(h.request)).toBeUndefined();
  h.gate.interrupt();
  h.gate.cancel();
  allow({ allowed: true, reason: '' });
  await rejects(running, 'Tool execution interrupted');
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('unknown');
  expect(JSON.parse((await h.gate.run(h.request))!.text)).toMatchObject({ status: 'unknown' });
  expect(h.sequence).not.toContain('handler');
  const restarted = new EffectGate({
    store: h.store,
    sessionId: h.sessionId,
    identity: h.ids,
    executor: h.registry,
    boundary: h.boundary,
  });
  expect(JSON.parse((await restarted.run(h.request))!.text)).toMatchObject({ status: 'unknown' });
  h.store.close();
});

test('core gate suppresses duplicate pending effects and close prevents finish', async () => {
  const h = setup();
  let done!: (value: JsonValue) => void;
  h.registry.register(
    definition('pending', 'Pending effect', {}),
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const request = { ...h.request, name: 'pending' };
  const pending = h.gate.run(request);
  await Promise.resolve();
  expect(await h.gate.run(request)).toBeUndefined();
  h.gate.interrupt();
  h.gate.close();
  done('late');
  await rejects(pending, 'interrupted');
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('unknown');
  expect(h.sequence).not.toContain('succeeded');
  h.store.close();
});

test('core gate close after execution resolves still returns before journal finish', async () => {
  const h = setup();
  const pending = h.gate.run(h.request);
  // Handler resolution queues the execution continuation, followed by this close,
  // followed by the gate continuation that would otherwise commit finish.
  await Promise.resolve();
  await Promise.resolve();
  h.gate.interrupt();
  h.gate.close();
  expect(await pending).toBeUndefined();
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('unknown');
  h.store.close();
});

test('closed dispatcher scope cannot finish even while the reusable gate remains open', async () => {
  const h = setup();
  expect(await h.gate.run(h.request, () => false)).toBeUndefined();
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('running');
  h.gate.interrupt();
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('unknown');
  h.store.close();
});
