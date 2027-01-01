import { expect, test } from 'bun:test';
import { conversationId, EffectGate, externalEnvelope } from '@ovh/core';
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

test('core effect gate preserves prepare, pre_tool, running, handler and finish', async () => {
  const h = setup();
  const result = await h.gate.run(h.request);
  expect(h.sequence).toEqual([
    'requested',
    'tool.requested',
    'pre_tool',
    'running',
    'tool.running',
    'handler',
    'tool.succeeded',
    'succeeded',
  ]);
  expect(result?.id).toBe(h.store.calls(h.sessionId)[0]?.id);
  expect(await h.gate.run(h.request)).toEqual(result);
  expect(h.sequence.filter((step) => step === 'handler')).toHaveLength(1);
  expect(
    h.store.conversations.history(h.sessionId).map(({ toolEvent }) => toolEvent?.state),
  ).toEqual(['running', 'completed']);
  const conflict = await h.gate.run({ ...h.request, input: { changed: true } });
  expect(JSON.parse(conflict!.text)).toEqual({
    status: 'failed',
    error: 'Call correlation conflict',
  });
  h.store.close();
});

test('a rejected call asks nothing and sends nothing', async () => {
  const h = setup();
  const asked: JsonValue[] = [];
  const gate = new EffectGate({
    store: h.store,
    sessionId: h.sessionId,
    identity: h.ids,
    executor: h.registry,
    boundary: h.boundary,
    approval: {
      required: () => true,
      ask: (_id, data) => {
        asked.push(data.input);
        return Promise.resolve(undefined);
      },
    },
  });
  await gate.run({ ...h.request, input: {} });
  expect(asked).toEqual([{}]);
  h.sequence.length = 0;
  const rejected = await gate.run({ ...h.request, providerCallId: 'rejected' }, () => true, {
    rejection: 'Nothing was sent.',
  });
  expect(JSON.parse(rejected!.text)).toMatchObject({
    status: 'failed',
    result: { error: 'Nothing was sent.' },
  });
  expect(asked).toHaveLength(1);
  expect(h.sequence).toEqual(['requested', 'tool.requested', 'tool.failed', 'failed']);
  h.store.close();
});

test('tool history names catalog aliases without assigning a server to local tools', async () => {
  const h = setup();
  const encoded = 'server__tool___53ea4e3e338d436bd3e89b14b98dc0819afc5d83';
  h.registry.register(definition(encoded, 'Catalog alias', {}), () => Promise.resolve('done'));
  const gate = new EffectGate({
    store: h.store,
    sessionId: h.sessionId,
    identity: h.ids,
    executor: h.registry,
    boundary: h.boundary,
    toolSource: (name) => (name === encoded ? 'mcp:server/tool' : 'mcp:catalog'),
  });
  await gate.run({ ...h.request, providerCallId: 'remote', name: encoded });
  await gate.run(h.request);
  const events = h.store.conversations.history(h.sessionId).map(({ toolEvent }) => toolEvent);
  expect(events).toMatchObject([
    { source: 'server', tool: 'tool', kind: 'tool_call' },
    { source: 'server', tool: 'tool', kind: 'tool_result' },
    { source: 'Runtime', tool: 'effect', kind: 'tool_call' },
    { source: 'Runtime', tool: 'effect', kind: 'tool_result' },
  ]);
  expect(h.store.calls(h.sessionId)[1]?.data).not.toHaveProperty('source');
  h.store.close();
});

test('core gate commits denial without an effect and maps unavailable and invalid calls to failed journal state', async () => {
  const h = setup(() => Promise.resolve({ allowed: false, reason: 'denied' }));
  expect(JSON.parse((await h.gate.run(h.request))!.text)).toMatchObject({ status: 'denied' });
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('denied');
  expect(h.sequence).not.toContain('handler');
  for (const [providerCallId, name, input, status] of [
    ['missing', 'absent', {}, 'failed'],
    ['invalid', 'effect', { extra: true }, 'failed'],
  ] as const) {
    expect(
      JSON.parse(
        (await h.gate.run({ scope: 'local', providerCallId, providerGen: 1, name, input }))!.text,
      ),
    ).toMatchObject({ status });
    expect(h.store.calls(h.sessionId).at(-1)?.state).toBe('failed');
  }
  expect(
    h.store.conversations.history(h.sessionId).map(({ toolEvent }) => toolEvent?.state),
  ).toEqual(['running', 'denied', 'running', 'failed', 'running', 'failed']);
  h.store.close();
});

test('cancellation during pre_tool keeps the call cancelled and never executes or retries it', async () => {
  let allow!: (value: { allowed: boolean; reason: string }) => void;
  const h = setup(
    () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  );
  const abort = new AbortController();
  const pending = h.gate.run(h.request, undefined, { signal: abort.signal });
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('requested');
  expect(await h.gate.run(h.request)).toBeUndefined();
  abort.abort();
  allow({ allowed: true, reason: '' });
  expect(await pending).toBeUndefined();
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('cancelled');
  expect(JSON.parse((await h.gate.run(h.request))!.text)).toMatchObject({ status: 'cancelled' });
  expect(h.sequence).not.toContain('handler');
  expect(
    h.store.conversations.history(h.sessionId).map(({ toolEvent }) => toolEvent?.state),
  ).toEqual(['running', 'cancelled']);
  const restarted = new EffectGate({
    store: h.store,
    sessionId: h.sessionId,
    identity: h.ids,
    executor: h.registry,
    boundary: h.boundary,
  });
  expect(JSON.parse((await restarted.run(h.request))!.text)).toMatchObject({ status: 'cancelled' });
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
  h.gate.close();
  expect(await pending).toBeUndefined();
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('unknown');
  h.store.close();
});

test('closed dispatcher scope cannot finish even while the reusable gate remains open', async () => {
  const h = setup();
  expect(await h.gate.run(h.request, () => false)).toBeUndefined();
  expect(h.store.calls(h.sessionId)[0]?.state).toBe('unknown');
  h.store.close();
});

test('a call carries the conversation of its own session, not the selected one', async () => {
  const h = setup();
  const other = h.store.create('/other').id;
  const seen: (string | undefined)[] = [];
  h.registry.register(
    definition('probe', 'Records the conversation', {}),
    (_input, _signal, context) => {
      seen.push(context?.conversationId);
      return Promise.resolve('done');
    },
  );
  const otherGate = new EffectGate({
    store: h.store,
    sessionId: other,
    identity: h.ids,
    executor: h.registry,
    boundary: h.boundary,
  });
  const call = (name: string) => ({ ...h.request, providerCallId: name, name });
  await otherGate.run(call('probe'));
  await h.gate.run({ ...call('probe'), providerCallId: 'second' });
  await otherGate.invoke('probe', {});
  expect(seen).toEqual([conversationId(other), conversationId(h.sessionId), conversationId(other)]);
  expect(seen[0]).not.toBe(conversationId(h.sessionId));
  h.store.close();
});

test('a result of recall is never stored, so deleted words keep no copy', async () => {
  const h = setup();
  h.registry.register(definition('recall', 'Search the past', {}), () =>
    Promise.resolve('Words of an earlier conversation'),
  );
  const request = { ...h.request, name: 'recall' };
  const result = await h.gate.run(request);
  expect(result?.text).toContain('Words of an earlier conversation');
  const stored = JSON.stringify([
    h.store.calls(h.sessionId),
    h.store.conversations.history(h.sessionId),
    h.store.snapshot(h.sessionId),
  ]);
  expect(stored).not.toContain('Words of an earlier');
  expect(JSON.parse((await h.gate.run(request))!.text)).toEqual({
    status: 'failed',
    error: 'Read the past again with a new tool call',
  });
  h.store.close();
});
