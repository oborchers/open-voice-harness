import { rejects } from '../rejections';
import { expect, test } from 'bun:test';
import { externalEnvelope, ToolCalls, parseHooks, EffectGate } from '@ovh/core';
import { Tools, definition, providerSchema, resolveSources, builtins } from '@ovh/tools';
import type { JsonValue, RuntimeConfig, ToolBoundary } from '@ovh/core/contracts';
import type { SourceLayer } from '@ovh/tools';
import { harness } from './helpers';

function setup(
  before: ToolBoundary['before'] = () => Promise.resolve({ allowed: true, reason: '' }),
  enabled?: string[],
) {
  const { store, ids } = harness();
  const session = store.create('/test');
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(store, session.id, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    before,
    event: (type, data) => store.recordEvent(session.id, type, data),
  };
  const registry = new Tools(boundary, enabled);
  const gate = new EffectGate({
    store,
    sessionId: session.id,
    identity: ids,
    executor: registry,
    boundary,
  });
  const tools = Object.assign(registry, {
    register: registry.register.bind(registry),
    registerTool: registry.registerTool.bind(registry),
    registerExternal: registry.registerExternal.bind(registry),
    definitions: registry.definitions.bind(registry),
    unavailable: registry.unavailable,
    invoke: gate.invoke.bind(gate),
    cancel: gate.cancel.bind(gate),
  });
  return { tools, store, ids, session, boundary };
}
const profile: RuntimeConfig['profile'] = { live: { adapter: 'fake' }, budget: 4000, strings: {} };
const describe = (name = 'counter') =>
  definition(name, 'Count calls', { text: { type: 'string' } });
function result(envelope: { text: string }) {
  return JSON.parse(envelope.text) as { status: string; result: JsonValue };
}

test('a definition names the effect of its tool, so that a provider can tell reads apart', () => {
  const h = setup();
  h.tools.register({ ...describe('look'), effect: 'read' }, () => Promise.resolve(null));
  h.tools.register({ ...describe('send'), effect: 'write' }, () => Promise.resolve(null));
  expect(h.tools.definitions().map(({ name, effect }) => [name, effect])).toEqual([
    ['look', 'read'],
    ['send', 'write'],
  ]);
});

test('registry validates before effects and logs external outcomes including failure and denial', async () => {
  const h = setup();
  let calls = 0;
  h.tools.register(describe(), () => {
    calls++;
    return Promise.resolve('done');
  });
  expect(h.tools.definitions()).toEqual([describe()]);
  expect(result(await h.tools.invoke('counter', { text: 'yes' })).status).toBe('succeeded');
  expect(result(await h.tools.invoke('counter', { text: 123 })).status).toBe('failed');
  expect(result(await h.tools.invoke('absent', {}))).toMatchObject({
    status: 'failed',
    result: { delivery: 'not_sent', next: 'Use only the tools that you were offered.' },
  });
  expect(calls).toBe(1);
  expect(() => h.tools.register(describe(), () => Promise.resolve(null))).toThrow('Duplicate');
  h.tools.register(describe('broken'), () => {
    return Promise.reject(new Error('test failure'));
  });
  expect(result(await h.tools.invoke('broken', { text: 'x' })).result).toMatchObject({
    error: 'test failure',
  });
  h.tools.register(describe('timeout'), () => Promise.resolve({ timedOut: true }));
  expect(result(await h.tools.invoke('timeout', { text: 'x' })).status).toBe('timeout');
  for (const [name, value] of [
    ['null_result', null],
    ['array_result', []],
    ['object_result', {}],
  ] as const) {
    h.tools.register(describe(name), () => Promise.resolve(value as JsonValue));
    expect(result(await h.tools.invoke(name, { text: 'x' })).status).toBe('succeeded');
  }
  expect(h.store.events(0).filter((event) => event.type === 'external.input')).toHaveLength(8);
  const denied = setup(() => Promise.resolve({ allowed: false, reason: 'policy says no' }));
  denied.tools.register(describe(), () => {
    return Promise.reject(new Error('must never execute'));
  });
  expect(result(await denied.tools.invoke('counter', { text: 'x' }, 'call_test'))).toMatchObject({
    status: 'denied',
    result: { reason: 'policy says no' },
  });
  const disabled = setup(undefined, []);
  disabled.tools.register(describe(), () => Promise.resolve(null));
  expect(disabled.tools.definitions()).toEqual([]);
});
test('unsupported schemas are unavailable without removing or weakening arguments', () => {
  const h = setup();
  for (const value of [
    null,
    [],
    true,
    { $ref: '#' },
    { type: 'object' },
    { type: 'object', additionalProperties: false, properties: [], required: [] },
    {
      type: 'object',
      additionalProperties: false,
      properties: { x: { type: 'string' } },
      required: [],
    },
    { type: 'array', items: false },
    { anyOf: true },
    { anyOf: null },
    { anyOf: [false] },
    { type: ['object', 'null'], properties: {}, additionalProperties: true },
  ])
    expect(providerSchema(value)).toBe(false);
  expect(providerSchema({ type: 'array', items: { type: 'string' } })).toBe(true);
  expect(providerSchema({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toBe(true);
  expect(
    providerSchema({
      type: ['object', 'null'],
      properties: {},
      required: [],
      additionalProperties: false,
    }),
  ).toBe(true);
  h.tools.register({ ...describe(), name: 'invalid.name' }, () => Promise.resolve(null));
  h.tools.register({ ...describe('unsupported'), parameters: { patternProperties: {} } }, () =>
    Promise.resolve(null),
  );
  h.tools.register(
    {
      ...describe('invalid'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: { x: { type: 'wrong-type' } },
        required: ['x'],
      },
    },
    () => Promise.resolve(null),
  );
  expect(h.tools.unavailable).toHaveLength(3);
  expect(h.tools.definitions()).toEqual([]);
});
test('cancellation while a hook or handler is pending prevents effects and post-close logging', async () => {
  let allow!: (value: { allowed: boolean; reason: string }) => void;
  const h = setup(
    () =>
      new Promise((resolve) => {
        allow = resolve;
      }),
  );
  let effects = 0;
  h.tools.register(describe(), () => {
    effects++;
    return Promise.resolve(null);
  });
  const invocation = h.tools.invoke('counter', { text: 'x' });
  h.tools.cancel();
  allow({ allowed: true, reason: '' });
  await rejects(invocation, 'interrupted');
  expect(effects).toBe(0);
  const active = setup();
  let done!: (value: JsonValue) => void;
  active.tools.register(
    describe(),
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const running = active.tools.invoke('counter', { text: 'x' });
  await Promise.resolve();
  active.tools.cancel();
  done('late');
  await rejects(running, 'interrupted');
  expect(active.store.events(0).some((event) => event.type === 'external.input')).toBe(false);
});
test('built-in declarations honor selection, strict read ranges and external source labels', async () => {
  const h = setup();
  builtins(h.tools, { ...profile, tools: { enabled: ['read', 'web_fetch', 'bash'] } }, (name) =>
    Promise.resolve(
      name === 'read'
        ? { path: '/test/read' }
        : name === 'web_fetch'
          ? { url: 'https://example.org/final' }
          : null,
    ),
  );
  expect(h.tools.definitions().map((entry) => entry.name)).toEqual(['bash', 'read', 'web_fetch']);
  expect((await h.tools.invoke('read', { path: 'read', offset: 0, limit: 32 })).source).toBe(
    'file:/test/read',
  );
  expect((await h.tools.invoke('web_fetch', { url: 'https://example.org' })).source).toBe(
    'web:https://example.org/final',
  );
  expect((await h.tools.invoke('bash', { command: 'true' })).source).toBe('tool:bash');
  const broken = setup();
  builtins(broken.tools, profile, () => {
    return Promise.reject(new Error('offline'));
  });
  expect((await broken.tools.invoke('web_fetch', { url: 'https://example.org' })).source).toBe(
    'web:https://example.org',
  );
  expect((await broken.tools.invoke('web_fetch', null)).source).toBe('web:invalid-url');
});
test('call journal survives restart and never repeats interrupted effects', () => {
  const h = setup();
  const journal = new ToolCalls(h.store, h.session.id, h.ids);
  const input = {
    scope: 'local',
    providerCallId: 'provider_call',
    providerGen: 1,
    name: 'counter',
    input: { text: 'x' },
  };
  const first = journal.prepare(input);
  expect(first.fresh).toBe(true);
  expect(journal.prepare(input).fresh).toBe(false);
  journal.running(first.call, '2026-12-13T00:00:00.000Z');
  const restarted = new ToolCalls(h.store, h.session.id, h.ids);
  expect(restarted.prepare(input).call.state).toBe('unknown');
  const envelope = h.boundary.envelope({
    id: first.call.id,
    source: 'tool:counter',
    kind: 'tool_result',
    time: h.boundary.now(),
    text: 'done',
  });
  journal.finish(first.call, envelope, 'succeeded');
  expect(h.store.calls(h.session.id)[0]?.state).toBe('unknown');
  const second = journal.prepare({ ...input, providerCallId: 'second' });
  journal.finish(second.call, envelope, 'denied');
  expect(
    journal.data(journal.prepare({ ...input, providerCallId: 'second' }).call).result?.text,
  ).toBe('done');
  expect(() => journal.data({ ...second.call, data: {} })).toThrow('Invalid persisted');
  expect(parseHooks({ config_version: 1 }).pre_tool).toBeUndefined();
  expect(() => parseHooks({ config_version: 2 })).toThrow('Invalid hooks');
});
test('pure source resolution excludes untrusted layers, filters selections and preserves origins', () => {
  const sources: SourceLayer['sources'] = {
    instructions: [
      { path: 'rules', text: 'global', source: 'global', trusted: true },
      { path: 'outside', text: 'bad', source: 'external', trusted: false },
    ],
    skills: [
      { name: 'selected', description: 'metadata only', path: 'SKILL.md', source: 'global' },
      { name: 'excluded', description: 'no', path: 'other', source: 'global' },
    ],
    mcpServers: [
      { name: 'selected', source: 'global', config: { transport: 'stdio' } },
      { name: 'excluded', source: 'global', config: { transport: 'http' } },
    ],
    hooks: [{ command: 'check' }],
  };
  const untrusted: SourceLayer = { name: 'untrusted', trusted: false, sources };
  expect(resolveSources([untrusted], profile).hooks).toEqual([]);
  const global = { ...untrusted, name: 'global', trusted: true };
  expect(resolveSources([global], profile).skills).toHaveLength(2);
  const selected = resolveSources(
    [
      global,
      {
        name: 'project',
        trusted: true,
        sources: {
          ...sources,
          instructions: [{ ...sources.instructions[0]!, text: 'project' }],
          hooks: [],
        },
      },
    ],
    { ...profile, skills: ['selected'], mcp_servers: ['selected'] },
  );
  expect(selected.instructions[0]?.text).toBe('project');
  expect(selected.skills).toHaveLength(1);
  expect(selected.mcpServers).toHaveLength(1);
  expect(selected.origins['instructions.rules']).toBe('project');
  expect(selected.origins['hooks']).toBe('global');
});

test('nullable optional arguments retain canonical omission and have a strict provider projection', async () => {
  const h = setup();
  h.tools.registerExternal(
    {
      name: 'paged',
      description: 'Read page',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          task_id: { type: 'string' },
          offset: { type: ['integer', 'null'], minimum: 0 },
        },
        required: ['task_id'],
      },
    },
    (input) => Promise.resolve(input),
    'mcp:fixture/paged',
  );
  expect(h.tools.unavailable).toEqual([]);
  expect(providerSchema(h.tools.definitions()[0]!.parameters)).toBe(true);
  expect(h.tools.definitions()[0]!.parameters).toMatchObject({ required: ['task_id', 'offset'] });
  expect(result(await h.tools.invoke('paged', { task_id: 'one' })).status).toBe('succeeded');
  expect(result(await h.tools.invoke('paged', { task_id: 'one', offset: null })).status).toBe(
    'succeeded',
  );
  expect(result(await h.tools.invoke('paged', { task_id: 'one', offset: -1 })).status).toBe(
    'failed',
  );
  h.tools.registerExternal(
    {
      name: 'not_nullable',
      description: 'Optional boolean',
      parameters: {
        type: 'object',
        properties: { enabled: { type: 'boolean' } },
        required: [],
        additionalProperties: false,
      },
    },
    () => Promise.resolve(null),
    'mcp:fixture/not_nullable',
  );
  expect(h.tools.definitions().map((entry) => entry.name)).toEqual(['paged']);
  h.store.close();
});
