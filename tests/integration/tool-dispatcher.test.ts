import { afterEach, expect, test } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  realpathSync,
  existsSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trust } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { definition } from '@ovh/tools';
import { FakeLive, liveAdapterDefinitions } from '@ovh/live';
import type { JsonValue, LiveConnect, LiveEvent, TranscriptToolEvent } from '@ovh/core/contracts';
import { provider, client, restarted } from './live-tool-helper';
import { virtualTime } from '../unit/time';
import type { Output } from './live-tool-helper';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});
function options(extra = '') {
  const root = mkdtempSync(join(tmpdir(), 'ovh-dispatch-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'global');
  const cwd = join(root, 'work');
  mkdirSync(home);
  mkdirSync(cwd);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1\n[profile]\nprompt="Test"\nbackend_prompt="Test backend"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "test-model"\n${extra}`,
  );
  return { home, cwd, port: 0 };
}
function envelope(output: Output) {
  return (JSON.parse(output.item.output) as { external: { text: string; source: string } })
    .external;
}
function outcome(output: Output) {
  return JSON.parse(envelope(output).text) as { status: string; result: JsonValue };
}

test('GPT submits finished reads immediately and continues after the full round', async () => {
  const peer = provider();
  const runtime = start(options(), { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  const first = Promise.withResolvers<JsonValue>();
  const second = Promise.withResolvers<JsonValue>();
  const started = Promise.withResolvers<void>();
  const order: string[] = [];
  runtime.tools.register({ ...definition('read_first', 'Read first', {}), effect: 'read' }, () => {
    order.push('first');
    return first.promise;
  });
  runtime.tools.register(
    { ...definition('read_second', 'Read second', {}), effect: 'read' },
    () => {
      order.push('second');
      started.resolve();
      return second.promise;
    },
  );
  runtime.tools.register(
    { ...definition('write_third', 'Write third', {}), effect: 'write' },
    () => {
      order.push('write');
      return Promise.resolve('saved');
    },
  );
  await client(runtime.url, cleanup);
  const secondOutput = peer.result('second');
  const result = peer.result('third');
  const ids = ['first', 'second', 'third'];
  const tools = ['read_first', 'read_second', 'write_third'];
  for (const index of [1, 0, 2]) {
    peer.event({
      type: 'response.output_item.done',
      response_id: 'batch',
      output_index: index,
      item: { type: 'function_call', call_id: ids[index], name: tools[index], arguments: '{}' },
    });
  }
  peer.event({ type: 'response.completed', response: { id: 'batch' } });
  await started.promise;
  expect(order).toEqual(['first', 'second']);
  second.resolve('second result');
  expect(outcome(await secondOutput)).toMatchObject({
    status: 'succeeded',
    result: 'second result',
  });
  expect(order).toEqual(['first', 'second']);
  expect(peer.requests.some(({ type }) => type === 'response.create')).toBe(false);
  first.resolve('first result');
  expect(outcome(await result)).toMatchObject({ status: 'succeeded', result: 'saved' });
  expect(order).toEqual(['first', 'second', 'write']);
  const out = peer.requests
    .filter(({ type }) => type === 'response.item.create' || type === 'response.create')
    .map((event) =>
      event['type'] === 'response.create' ? 'continue' : (event['item'] as Output['item']).call_id,
    );
  expect(out).toEqual(['second', 'first', 'third', 'continue']);
});

test('real voice websocket dispatches file/shell functions, logs envelopes before results, and continues the configured backend', async () => {
  const opts = options(
    '[profile.approvals]\nmode="auto"\n[profile.tools]\nsearch_backend="openai-hosted"',
  );
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const startup = peer.requests.find((value) => value['type'] === 'session.start') as {
    session: {
      delegation: { responses: { model: string; tools: { name?: string; type: string }[] } };
    };
  };
  expect(startup.session.delegation.responses.model).toBe('test-model');
  expect(startup.session.delegation.responses.tools).toContainEqual({ type: 'web_search' });
  expect(startup.session.delegation.responses.tools.some((tool) => tool.name === 'edit')).toBe(
    true,
  );
  const invoke = async (id: string, name: string, input: JsonValue) => {
    const output = peer.result(id);
    peer.call(id, name, input);
    const value = await output;
    expect(
      runtime.store
        .events(0)
        .some(
          (event) =>
            event.type === 'external.input' &&
            JSON.stringify(event.data).includes(envelope(value).text.replaceAll('"', '\\"')),
        ),
    ).toBe(true);
    return value;
  };
  expect(
    outcome(await invoke('write', 'write', { path: 'example.txt', text: 'before' })).status,
  ).toBe('succeeded');
  expect(
    outcome(await invoke('read', 'read', { path: 'example.txt', offset: 0, limit: 64 })).result,
  ).toMatchObject({ text: 'before' });
  expect(
    envelope(
      await invoke('edit', 'edit', { path: 'example.txt', old: 'before', replacement: 'after' }),
    ).source,
  ).toBe(`file:${realpathSync(opts.cwd)}/example.txt`);
  expect(readFileSync(join(opts.cwd, 'example.txt'), 'utf8')).toBe('after');
  expect(
    outcome(await invoke('bash', 'bash', { command: 'printf command-result' })).result,
  ).toMatchObject({ stdout: 'command-result' });
  expect(outcome(await invoke('absent', 'absent', {})).status).toBe('failed');
  const malformed = peer.result('malformed');
  peer.call('malformed', 'read', {}, 'not json');
  expect(outcome(await malformed).status).toBe('failed');
  expect(peer.requests.filter((value) => value['type'] === 'response.create')).toHaveLength(6);
  const sessionId = runtime.store.events(0)[0]!.sessionId;
  expect(runtime.store.calls(sessionId).map((call) => call.state)).toEqual([
    'succeeded',
    'succeeded',
    'succeeded',
    'succeeded',
    'failed',
    'failed',
  ]);
  peer.event({
    type: 'response.output_item.done',
    item: {
      type: 'web_search_call',
      id: 'search_1',
      action: { query: 'example', sources: [{ url: 'https://example.org' }] },
    },
  });
  peer.event({
    type: 'response.output_item.done',
    item: { type: 'web_search_call', id: 'search_1' },
  });
  const searches = runtime.store
    .events(0)
    .filter(
      (event) =>
        event.type === 'external.input' &&
        JSON.stringify(event.data).includes('gpt-live:web:hosted-search'),
    );
  expect(searches).toHaveLength(1);
  expect(JSON.stringify(searches)).toContain('https://example.org');
});
/** A call over an adapter whose provider events the test emits itself. */
async function scripted() {
  const opts = options();
  const config = join(opts.home, 'config.toml');
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace(/adapter="gpt-live"[\s\S]*/, 'adapter="fixture-live"\n'),
  );
  const base = liveAdapterDefinitions().find(({ descriptor }) => descriptor.id === 'fake')!;
  const descriptor = { ...base.descriptor, id: 'fixture-live' };
  const emit = new Set<(event: LiveEvent) => void>();
  let generation = -1;
  const created: FakeLive[] = [];
  const runtime = start(opts, {
    liveDefinitions: [
      {
        descriptor,
        select(raw) {
          return {
            ...base.select(raw),
            descriptor,
            create: () => {
              const live = new (class extends FakeLive {
                override subscribe(listener: (event: LiveEvent) => void) {
                  const stop = super.subscribe(listener);
                  emit.add(listener);
                  return () => {
                    stop();
                    emit.delete(listener);
                  };
                }

                override connect(input: LiveConnect) {
                  generation = input.providerGen;
                  super.connect(input);
                }
              })();
              created.push(live);
              return live;
            },
          };
        },
      },
    ],
  });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  expect(generation).toBeGreaterThanOrEqual(0);
  const provide = (event: LiveEvent) => {
    for (const listener of emit) listener(event);
  };
  return { runtime, generation, provide, live: created.at(-1)! };
}

test('a registered adapter supplies hosted result provenance to the journal', async () => {
  const { runtime, generation, provide } = await scripted();
  const event = {
    type: 'hostedToolResult',
    providerGen: generation,
    id: 'fixture-result',
    name: 'lookup',
    source: 'fixture-catalog',
    text: 'Result from the extension',
  } satisfies LiveEvent;
  provide(event);
  const results = runtime.store.events(0).filter(({ type }) => type === 'external.input');
  expect(results.find(({ data }) => JSON.stringify(data).includes(event.text))?.data).toMatchObject(
    {
      source: 'fixture-live:fixture-catalog',
      text: event.text,
    },
  );
});

test('a provider that cancels a call stops it, and no result goes back', async () => {
  const { runtime, generation, provide, live } = await scripted();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<JsonValue>();
  runtime.tools.register({ ...definition('slow_read', 'Slow read', {}), effect: 'read' }, () => {
    started.resolve();
    return finish.promise;
  });
  const call = { type: 'toolRequested', providerGen: generation, callId: 'slow' } as const;
  provide({ ...call, callScope: 'scope', responseId: '', name: 'slow_read', arguments: '{}' });
  await started.promise;
  provide({ type: 'toolCancelled', providerGen: generation, callId: 'other' });
  provide({ type: 'toolCancelled', providerGen: generation, callId: 'slow' });
  finish.resolve('late');
  await Bun.sleep(20);
  expect(live.received.filter(({ kind }) => kind === 'tool_result')).toEqual([]);
  expect(runtime.store.calls(runtime.messages.ports.sessionId)).toMatchObject([
    { state: 'unknown' },
  ]);
});

test('denying pre_tool blocks effects and logs canonical hook input and denial as external content', async () => {
  const opts = options('[profile.approvals]\nmode="auto"');
  const hook = join(opts.cwd, 'deny.sh');
  writeFileSync(
    hook,
    '#!/bin/sh\ncat > hook-input.json\nprintf \'{"reason":"denied by test"}\'\nexit 2\n',
    { mode: 0o700 },
  );
  writeFileSync(
    join(opts.home, 'hooks.toml'),
    `config_version=1\n[[pre_tool]]\ncommand="${hook}"\n`,
  );
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const output = peer.result('denied');
  peer.call('denied', 'write', { path: 'no-effect', text: 'blocked' });
  expect(outcome(await output)).toMatchObject({
    status: 'denied',
    result: { reason: 'denied by test' },
  });
  expect(existsSync(join(opts.cwd, 'no-effect'))).toBe(false);
  const input = JSON.parse(readFileSync(join(opts.cwd, 'hook-input.json'), 'utf8')) as {
    [key: string]: unknown;
  };
  expect(input).toMatchObject({
    schema: 1,
    toolName: 'write',
    qualifiedName: 'write',
    workingFolder: realpathSync(opts.cwd),
  });
  expect(input['callId']).toMatch(/^call_/);
  const session = runtime.store.events(0)[0]!.sessionId;
  expect(runtime.store.calls(session)[0]?.state).toBe('denied');
  expect(
    runtime.store
      .events(0)
      .filter((event) => event.type === 'external.input')
      .some((event) => JSON.stringify(event.data).includes('hook_result')),
  ).toBe(true);
});
test('counter effect runs once across provider closure, reconnect and database restart; old-generation result is never submitted', async () => {
  const opts = options();
  let peer = provider();
  let runtime = start(opts, { liveSockets: peer.factory });
  let active = true;
  cleanup.push(() => {
    if (active) runtime.close();
  });
  const first = await client(runtime.url, cleanup);
  let effects = 0;
  let finish!: (value: JsonValue) => void;
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const counter = definition('counter', 'Increment once', {});
  runtime.tools.register(counter, () => {
    effects++;
    began();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  peer.call('once', 'counter', {});
  await started;
  const sessionId = runtime.store.events(0)[0]!.sessionId;
  expect(runtime.store.calls(sessionId)[0]?.state).toBe('running');
  first.ws.send(JSON.stringify({ type: 'finish' }));
  await first.closed;
  expect(runtime.store.calls(sessionId)[0]?.state).toBe('unknown');
  await client(runtime.url, cleanup);
  const repeated = peer.result('once');
  peer.call('once', 'counter', {});
  expect(outcome(await repeated).status).toBe('unknown');
  finish('late');
  await Promise.resolve();
  expect(peer.requests.filter((value) => value['type'] === 'response.item.create')).toHaveLength(1);
  runtime.close();
  active = false;
  peer = provider();
  runtime = start(opts, { liveSockets: peer.factory });
  active = true;
  runtime.tools.register(counter, () => {
    effects++;
    return Promise.resolve('should not execute');
  });
  await client(runtime.url, cleanup);
  const afterRestart = peer.result('once');
  peer.call('once', 'counter', {});
  expect(outcome(await afterRestart).status).toBe('unknown');
  expect(effects).toBe(1);
  const complete = peer.result('complete');
  peer.call('complete', 'counter', {});
  expect(outcome(await complete).status).toBe('succeeded');
  runtime.close();
  active = false;
  peer = provider();
  runtime = start(opts, { liveSockets: peer.factory });
  active = true;
  runtime.tools.register(counter, () => {
    effects++;
    return Promise.resolve(null);
  });
  await client(runtime.url, cleanup);
  const saved = peer.result('complete');
  peer.call('complete', 'counter', {});
  expect(outcome(await saved).status).toBe('succeeded');
  expect(effects).toBe(2);
  runtime.close();
  active = false;
});
test('trusted hook layers and profile selection apply at startup, unknown search implementations fail', () => {
  const opts = options('[profile.tools]\nenabled=["read"]\nsearch_backend="disabled"\n');
  mkdirSync(join(opts.cwd, '.ovh'));
  writeFileSync(
    join(opts.cwd, '.ovh/hooks.toml'),
    'config_version=1\n[[pre_tool]]\ncommand="false"\n',
  );
  let runtime = start(opts, { liveSockets: provider().factory });
  expect(runtime.sources.hooks).toEqual([]);
  expect(runtime.tools.definitions().map((entry) => entry.name)).toEqual(['read']);
  runtime.close();
  trust(opts);
  runtime = start(opts, { liveSockets: provider().factory });
  expect(runtime.sources.hooks).toEqual([{ command: 'false' }]);
  runtime.close();
  const unknown = options('[profile.tools]\nsearch_backend="unknown"\n');
  expect(() => start(unknown, { liveSockets: provider().factory })).toThrow('Unknown search');
});

test('search backend registry supports a local extension through the same hook and envelope path', async () => {
  const opts = options(
    '[profile.approvals]\nmode="auto"\n[profile.tools]\nsearch_backend="fixture-local"\n',
  );
  const peer = provider();
  const runtime = start(opts, {
    liveSockets: peer.factory,
    searchBackends: new Map([
      [
        'fixture-local',
        (registry) => {
          registry.register(
            definition('web_search', 'Fixture search', { query: { type: 'string' } }),
            (input) => Promise.resolve({ input, sources: ['https://example.org'] }),
          );
          return [];
        },
      ],
    ]),
  });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const output = peer.result('local-search');
  peer.call('local-search', 'web_search', { query: 'example' });
  expect(outcome(await output)).toMatchObject({
    status: 'succeeded',
    result: { sources: ['https://example.org'] },
  });
  const disabled = options('[profile.tools]\nsearch_backend="disabled"\n');
  const disabledPeer = provider();
  const disabledRuntime = start(disabled, { liveSockets: disabledPeer.factory });
  cleanup.push(() => disabledRuntime.close());
  await client(disabledRuntime.url, cleanup);
  expect(JSON.stringify(disabledPeer.requests)).not.toContain('"type":"web_search"');
});

test('a new generation waits for the interrupted handler and then runs its own effects', async () => {
  const opts = options();
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  let finishOld!: (value: JsonValue) => void;
  let finishNew!: (value: JsonValue) => void;
  let beganOld!: () => void;
  let beganNew!: () => void;
  const oldStarted = new Promise<void>((resolve) => {
    beganOld = resolve;
  });
  const newStarted = new Promise<void>((resolve) => {
    beganNew = resolve;
  });
  runtime.tools.register(definition('slow_old', 'Old pending effect', {}), () => {
    beganOld();
    return new Promise((resolve) => {
      finishOld = resolve;
    });
  });
  runtime.tools.register(definition('slow_new', 'New pending effect', {}), () => {
    beganNew();
    return new Promise((resolve) => {
      finishNew = resolve;
    });
  });
  runtime.tools.register(definition('after_old', 'Next effect', {}), () =>
    Promise.resolve('still ready'),
  );
  const first = await client(runtime.url, cleanup);
  peer.call('old', 'slow_old', {});
  await oldStarted;
  peer.call('old-queued', 'after_old', {});
  first.ws.send(JSON.stringify({ type: 'finish' }));
  await first.closed;
  await client(runtime.url, cleanup);
  const current = peer.result('new');
  peer.call('new', 'slow_new', {});
  await new Promise<void>((resolve) => setImmediate(resolve));
  const sessionId = runtime.store.events(0)[0]!.sessionId;
  expect(runtime.store.calls(sessionId).map((call) => call.state)).toEqual([
    'unknown',
    'cancelled',
    'requested',
  ]);
  finishOld('late');
  await newStarted;
  expect(runtime.store.calls(sessionId).map((call) => call.state)).toEqual([
    'unknown',
    'cancelled',
    'running',
  ]);
  const next = peer.result('next');
  peer.call('next', 'after_old', {});
  finishNew('new connection result');
  expect(outcome(await current)).toMatchObject({
    status: 'succeeded',
    result: 'new connection result',
  });
  expect(outcome(await next)).toMatchObject({ status: 'succeeded', result: 'still ready' });
  expect(peer.requests.filter((value) => value['type'] === 'response.item.create')).toHaveLength(2);
});

test('voice delegation receives only skill metadata, then loads and uses a skill through the shared dispatcher', async () => {
  const opts = options('[profile.approvals]\nmode="auto"');
  mkdirSync(join(opts.home, 'skills/voice-example'), { recursive: true });
  writeFileSync(join(opts.home, 'AGENTS.md'), 'GLOBAL_VOICE_RULE');
  writeFileSync(
    join(opts.home, 'skills/voice-example/SKILL.md'),
    '---\nname: voice-example\ndescription: Write the demonstration file\n---\nACTIVATION_ONLY: write skill-result.txt with the content skill used.',
  );
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const startup = peer.requests.find((value) => value['type'] === 'session.start');
  const session = (
    startup as {
      session: { instructions: string; delegation: { responses: { instructions: string } } };
    }
  ).session;
  for (const instructions of [session.instructions, session.delegation.responses.instructions]) {
    expect(instructions).toContain('GLOBAL_VOICE_RULE');
    expect(instructions).toContain('Write the demonstration file');
    expect(instructions).not.toContain('ACTIVATION_ONLY');
  }
  const invoke = async (id: string, name: string, input: JsonValue) => {
    const result = peer.result(id);
    peer.call(id, name, input);
    return result;
  };
  const catalog = await invoke('skill-list', 'skills_list', { offset: 0 });
  expect(outcome(catalog).status).toBe('succeeded');
  expect(envelope(catalog).text).not.toContain('ACTIVATION_ONLY');
  const activated = await invoke('skill-load', 'skill_load', {
    name: 'voice-example',
    resource: null,
  });
  expect(envelope(activated).text).toContain('ACTIVATION_ONLY');
  expect(envelope(activated).source).toBe('tool:skill_load');
  await invoke('skill-use', 'write', { path: 'skill-result.txt', text: 'skill used' });
  expect(readFileSync(join(opts.cwd, 'skill-result.txt'), 'utf8')).toBe('skill used');
  expect(peer.requests.filter((value) => value['type'] === 'response.create')).toHaveLength(3);
  expect(
    runtime.store
      .events(0)
      .filter(
        (value) =>
          value.type === 'external.input' &&
          (value.data as { kind?: string }).kind === 'tool_result',
      ),
  ).toHaveLength(3);

  // A direct read of the listed SKILL.md is the same load. A later page and another file are not.
  const path = join(opts.home, 'skills/voice-example/SKILL.md');
  await invoke('skill-read', 'read', { path });
  symlinkSync(path, join(opts.cwd, 'alias.md'));
  await invoke('skill-alias', 'read', { path: 'alias.md', offset: 0 });
  await invoke('skill-page', 'read', { path, offset: 3 });
  await invoke('other-read', 'read', { path: join(opts.home, 'AGENTS.md') });
  await invoke('skill-gone', 'skill_load', { name: 'absent', resource: null });
  const skill = { name: 'voice-example', summary: 'Write the demonstration file' };
  const events = runtime.store
    .events(0)
    .flatMap(({ type, data }) =>
      type === 'conversation.transcript'
        ? [(data as { toolEvent?: TranscriptToolEvent }).toolEvent!]
        : [],
    )
    .filter(Boolean);
  const results = events.filter(({ kind }) => kind === 'tool_result');
  // The start says it too, so a running load already has its words.
  expect(events.filter(({ kind }) => kind === 'tool_call').map((event) => event.skill)).toEqual(
    results.map((event) => event.skill),
  );
  expect(results.map((event) => [event.tool, event.state, event.skill])).toEqual([
    ['skills_list', 'completed', undefined],
    ['skill_load', 'completed', skill],
    ['write', 'completed', undefined],
    ['read', 'completed', skill],
    ['read', 'completed', skill],
    ['read', 'completed', undefined],
    ['read', 'completed', undefined],
    ['skill_load', 'failed', undefined],
  ]);
});

test('backend without its own prompt inherits profile rules, skill metadata and the live clock', async () => {
  const opts = options();
  const configPath = join(opts.home, 'config.toml');
  writeFileSync(
    configPath,
    readFileSync(configPath, 'utf8').replace('backend_prompt="Test backend"\n', ''),
  );
  writeFileSync(join(opts.home, 'AGENTS.md'), 'INHERITED_RULE');
  mkdirSync(join(opts.home, 'skills/inherited'), { recursive: true });
  writeFileSync(
    join(opts.home, 'skills/inherited/SKILL.md'),
    '---\nname: inherited\ndescription: Inherited metadata\n---\nSECRET_BODY',
  );
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const startup = peer.requests.find((value) => value['type'] === 'session.start') as {
    session: { instructions: string; delegation: { responses: { instructions: string } } };
  };
  const live = startup.session.instructions;
  const backend = startup.session.delegation.responses.instructions;
  // Both read the same instructions. The adapter's notes follow them, different for each model.
  const notes = live.indexOf('\nDelegation policy:');
  expect(backend.slice(0, backend.lastIndexOf('\n'))).toBe(live.slice(0, notes));
  expect(backend).not.toContain('Delegation policy:');
  expect(backend).toStartWith('Test\n');
  expect(backend).toContain('INHERITED_RULE');
  expect(backend).toContain('Inherited metadata');
  expect(backend).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect(backend).toMatch(
    /This voice connection started on \w+day, \d{4}-\d{2}-\d{2} at \d{2}:\d{2} /,
  );
  expect(backend).not.toContain('SECRET_BODY');
});

// A new browser brings its own media peer, so it gets a new provider session.
test('client-only loss lets one pending effect finish during grace, then opens a new session', async () => {
  const opts = options();
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  let effects = 0;
  let began!: () => void;
  let complete!: (value: JsonValue) => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  runtime.tools.register(definition('grace_effect', 'Pending effect', {}), () => {
    effects++;
    began();
    return new Promise((resolve) => {
      complete = resolve;
    });
  });
  const first = await client(runtime.url, cleanup);
  const output = peer.result('grace');
  peer.call('grace', 'grace_effect', {});
  await started;
  first.ws.close();
  await first.closed;
  const id = runtime.store.events(0)[0]!.sessionId;
  expect(runtime.store.calls(id)[0]!.state).toBe('running');
  complete('finished while client away');
  expect(outcome(await output).status).toBe('succeeded');
  await client(runtime.url, cleanup);
  expect(peer.requests.filter((request) => request['type'] === 'session.start')).toHaveLength(2);
  expect(runtime.store.calls(id)[0]!.state).toBe('succeeded');
  expect(effects).toBe(1);
});

test('one live voice connection discovers and calls same-name MCP tools on distinct local transports', async () => {
  const { httpPeer, stdio, put, cleanup: mcpCleanup } = await import('./mcp-helpers');
  cleanup.push(() => {
    mcpCleanup.reverse().forEach((fn) => fn());
    mcpCleanup.length = 0;
  });
  const opts = options();
  const remote = httpPeer();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n${stdio('local', join(opts.cwd, 'started'))}\n[servers.remote]\ntransport="http"\nurl="${remote.url}"`,
  );
  const peer = provider();
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const invoke = async (id: string, name: string, input: JsonValue) => {
    const result = peer.result(id);
    peer.call(id, name, input);
    return result;
  };
  expect(
    envelope(await invoke('discover-local', 'mcp_discover', { server: 'local', query: '' })).text,
  ).toContain('local__echo');
  expect(
    envelope(await invoke('discover-remote', 'mcp_discover', { server: 'remote', query: '' })).text,
  ).toContain('remote__echo');
  const local = envelope(
    await invoke('local-call', 'mcp_call', { name: 'local__echo', arguments: '{"text":"first"}' }),
  );
  const external = envelope(
    await invoke('remote-call', 'mcp_call', {
      name: 'remote__echo',
      arguments: '{"text":"second"}',
    }),
  );
  expect(local.source).toBe('mcp:local/echo');
  expect(local.text).toContain('first');
  expect(external.source).toBe('mcp:remote/echo');
  expect(external.text).toContain('second');
  expect(external.text).not.toContain('first');
  expect(remote.counts.call).toBe(1);
});

for (const transition of ['active call', 'browser reconnect', 'provider reconnect', 'hangup']) {
  test(`a detached MCP call delivers one result after ${transition}`, async () => {
    const { httpPeer, put, cleanup: mcpCleanup } = await import('./mcp-helpers');
    cleanup.push(() =>
      mcpCleanup
        .splice(0)
        .reverse()
        .forEach((close) => close()),
    );
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const listed = Promise.withResolvers<void>();
    const opts = options();
    const remote = httpPeer({
      callGate: release.promise,
      onCall: () => entered.resolve(),
      onMethod: (method) => {
        if (method === 'tools/list') listed.resolve();
      },
    });
    put(
      join(opts.home, 'mcp.toml'),
      `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"`,
    );
    const peer = provider();
    const time = virtualTime();
    const runtime = start(opts, { liveSockets: peer.factory, liveScheduler: time.scheduler });
    cleanup.push(() => runtime.close());
    cleanup.push(() => release.resolve());
    const voice = await client(runtime.url, cleanup);
    await listed.promise;
    const discovered = peer.result('slow-discover');
    peer.call('slow-discover', 'mcp_discover', { server: 'remote', query: '' });
    expect(envelope(await discovered).text).toContain('remote__echo');
    // Once when the conversation is prepared, once when the model discovers the server.
    expect(remote.counts.list).toBe(2);
    expect(peer.requests[0]?.['session']).not.toHaveProperty('delegation.acknowledgement_delay_ms');

    const pending = peer.result('slow-call');
    peer.call('slow-call', 'mcp_call', {
      name: 'remote__echo',
      arguments: '{"text":"late answer"}',
    });
    await entered.promise;
    const id = runtime.store.events(0)[0]!.sessionId;
    expect(runtime.store.snapshot(id, true).activeVoiceTools?.map(({ name }) => name)).toEqual([
      'remote__echo',
    ]);
    time.advance(2000);
    expect(peer.requests.filter(({ type }) => type === 'session.commentary.append')).toMatchObject([
      { delegation_id: null, content: 'I am still waiting for a tool to finish.' },
    ]);
    time.advance(10000);
    expect(outcome(await pending).status).toBe('pending');
    expect(peer.requests.filter(({ type }) => type === 'response.create')).toHaveLength(2);
    // The delegate can continue the turn while the remote server has yet to reply.
    peer.event({ type: 'response.created', response: { id: 'continued' } });
    peer.event({ type: 'response.completed', response: { id: 'continued' } });
    expect(runtime.store.calls(id).at(-1)?.state).toBe('running');

    if (transition === 'hangup') {
      voice.ws.send(JSON.stringify({ type: 'finish' }));
      await voice.closed;
    } else if (transition === 'browser reconnect') {
      voice.ws.close();
      await voice.closed;
      await client(runtime.url, cleanup);
    } else if (transition === 'provider reconnect') {
      peer.disconnect();
      time.advance(5000);
      await restarted(peer.requests);
    }
    const delivered = Promise.withResolvers<void>();
    cleanup.push(
      runtime.store.subscribe((event) => {
        if (
          event.type === 'conversation.transcript' &&
          JSON.stringify(event.data).includes('late answer')
        )
          delivered.resolve();
      }),
    );
    release.resolve();
    await delivered.promise;
    expect(runtime.store.messages(id)).toHaveLength(1);
    expect(runtime.store.calls(id).at(-1)?.state).toBe('succeeded');
    expect(runtime.store.snapshot(id, true).activeVoiceTools).toEqual([]);
    expect(peer.requests.filter(({ type }) => type === 'response.item.create')).toHaveLength(2);
    if (transition !== 'hangup') await Bun.sleep(550);
    time.advance(1000);
    const results = peer.requests.filter(
      ({ type, content }) =>
        type === 'session.commentary.append' && String(content).includes('late answer'),
    );
    expect(results).toHaveLength(transition === 'hangup' ? 0 : 1);
    expect(remote.counts.call).toBe(1);
    if (transition === 'active call') {
      voice.ws.send(JSON.stringify({ type: 'finish' }));
      await voice.closed;
      await client(runtime.url, cleanup);
      await Bun.sleep(550);
      time.advance(1000);
      expect(
        peer.requests.filter(
          ({ type, content }) =>
            type === 'session.commentary.append' && String(content).includes('late answer'),
        ),
      ).toHaveLength(1);
    }
  });
}

test('zero wait and progress keep the existing synchronous tool reply and provider defaults', async () => {
  const peer = provider();
  const time = virtualTime();
  const runtime = start(options('[profile.tools]\nlive_wait_ms=0\nlive_progress_ms=0'), {
    liveSockets: peer.factory,
    liveScheduler: time.scheduler,
  });
  cleanup.push(() => runtime.close());
  const began = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<JsonValue>();
  runtime.tools.register(definition('manual_tool', 'Manual tool', {}), () => {
    began.resolve();
    return finish.promise;
  });
  await client(runtime.url, cleanup);
  expect(peer.requests[0]?.['session']).toMatchObject({ delegation: { type: 'responses' } });
  const reply = peer.result('manual-tool');
  peer.call('manual-tool', 'manual_tool', {});
  await began.promise;
  time.advance(13000);
  expect(
    peer.requests.filter(
      ({ type }) => type === 'session.commentary.append' || type === 'response.item.create',
    ),
  ).toHaveLength(0);
  finish.resolve('finished normally');
  expect(outcome(await reply)).toMatchObject({ status: 'succeeded', result: 'finished normally' });
});

for (const [effect, when, reconnect] of [
  ['read', 'in the same connection', false],
  ['write', 'in the same connection', false],
  ['write', 'after provider reconnect', true],
] as const) {
  test(`detaching a write releases a ${effect} ${when} while the first effect continues`, async () => {
    const peer = provider();
    const time = virtualTime();
    const runtime = start(options('[profile.tools]\nlive_progress_ms=0'), {
      liveSockets: peer.factory,
      liveScheduler: time.scheduler,
    });
    cleanup.push(() => runtime.close());
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    runtime.tools.register(
      { ...definition('first_write', 'First write', {}), effect: 'write' },
      () => {
        firstStarted.resolve();
        return first.promise;
      },
    );
    runtime.tools.register({ ...definition('second_tool', 'Second tool', {}), effect }, () => {
      secondStarted.resolve();
      return second.promise;
    });
    await client(runtime.url, cleanup);
    const placeholderOne = peer.result('one');
    const placeholderTwo = peer.result('two');
    peer.call('one', 'first_write', {});
    if (!reconnect) peer.call('two', 'second_tool', {});
    await firstStarted.promise;
    const id = runtime.store.events(0)[0]!.sessionId;
    expect(runtime.store.calls(id).map(({ state }) => state)).toEqual(
      reconnect ? ['running'] : ['running', 'requested'],
    );
    time.advance(12000);
    expect(outcome(await placeholderOne).status).toBe('pending');
    if (reconnect) {
      peer.disconnect();
      time.advance(5000);
      await restarted(peer.requests);
      peer.call('two', 'second_tool', {});
    }
    await secondStarted.promise;
    expect(peer.requests.filter(({ type }) => type === 'response.item.create')).toHaveLength(1);
    time.advance(11999);
    expect(peer.requests.filter(({ type }) => type === 'response.item.create')).toHaveLength(1);
    time.advance(1);
    expect(outcome(await placeholderTwo).status).toBe('pending');
    peer.event({ type: 'response.created', response: { id: 'continued' } });
    peer.event({ type: 'response.completed', response: { id: 'continued' } });

    const delivered = Promise.withResolvers<void>();
    cleanup.push(
      runtime.store.subscribe(({ type }) => {
        if (type === 'conversation.transcript') delivered.resolve();
      }),
    );
    first.resolve('first write is done');
    await delivered.promise;
    await Bun.sleep(550);
    time.advance(1000);
    expect(
      peer.requests.filter(
        ({ type, content }) =>
          type === 'session.commentary.append' && String(content).includes('first write is done'),
      ),
    ).toHaveLength(1);
    expect(runtime.store.calls(id)).toMatchObject([
      { state: 'succeeded', data: { deferred: true } },
      { state: 'running', data: { deferred: true } },
    ]);
    second.resolve('second tool is done');
  });
}

test('the progress and deferral timers start only after pre-tool approval', async () => {
  const opts = options();
  const marker = join(opts.cwd, 'approval-waiting');
  const approval = join(opts.cwd, 'approval-granted');
  writeFileSync(
    join(opts.cwd, 'approval.mjs'),
    `
    await Bun.write('approval-waiting', 'waiting for approval');
    while (!(await Bun.file('approval-granted').exists())) await Bun.sleep(5);
  `,
  );
  writeFileSync(
    join(opts.home, 'hooks.toml'),
    `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=["approval.mjs"]`,
  );
  const peer = provider();
  const time = virtualTime();
  const runtime = start(opts, { liveSockets: peer.factory, liveScheduler: time.scheduler });
  cleanup.push(() => runtime.close());
  cleanup.push(() => writeFileSync(approval, 'granted'));
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<string>();
  runtime.tools.register(definition('gated_tool', 'Requires approval', {}), () => {
    started.resolve();
    return finish.promise;
  });
  await client(runtime.url, cleanup);
  const pending = peer.result('requires-approval');
  peer.call('requires-approval', 'gated_tool', {});
  for (let attempt = 0; attempt < 100 && !existsSync(marker); attempt++) await Bun.sleep(10);
  expect(existsSync(marker)).toBe(true);
  const id = runtime.store.events(0)[0]!.sessionId;
  time.advance(15000);
  const toolUpdates = () =>
    peer.requests.filter(
      ({ type }) => type === 'session.commentary.append' || type === 'response.item.create',
    );
  expect(runtime.store.calls(id).map(({ state }) => state)).toEqual(['requested']);
  expect(toolUpdates()).toHaveLength(0);
  writeFileSync(approval, 'granted');
  await started.promise;
  time.advance(1999);
  expect(toolUpdates()).toHaveLength(0);
  time.advance(1);
  expect(toolUpdates()).toMatchObject([{ type: 'session.commentary.append' }]);
  time.advance(10000);
  expect(outcome(await pending).status).toBe('pending');
  finish.resolve('approval granted and effect completed');
});

test('provider expiry preserves a running voice tool and delivers its result after replacement', async () => {
  const peer = provider();
  const time = virtualTime();
  const runtime = start(options(), { liveSockets: peer.factory, liveScheduler: time.scheduler });
  cleanup.push(() => runtime.close());
  const started = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<JsonValue>();
  let effects = 0;
  runtime.tools.register(definition('slow_expiry', 'Tool running during expiry', {}), () => {
    effects++;
    started.resolve();
    return complete.promise;
  });
  cleanup.push(() => complete.resolve('Late expiry result'));
  await client(runtime.url, cleanup);
  peer.call('expiry', 'slow_expiry', {});
  await started.promise;

  peer.receive({ type: 'session.closed', reason: 'expired' });
  time.advance(5000);
  await restarted(peer.requests);
  const id = runtime.store.events(0)[0]!.sessionId;
  expect(runtime.store.calls(id)[0]).toMatchObject({ state: 'running', data: { deferred: true } });

  const delivered = Promise.withResolvers<void>();
  cleanup.push(
    runtime.store.subscribe((event) => {
      if (
        event.type === 'conversation.transcript' &&
        JSON.stringify(event.data).includes('Late expiry result')
      )
        delivered.resolve();
    }),
  );
  complete.resolve('Late expiry result');
  await delivered.promise;
  expect(runtime.store.calls(id)[0]?.state).toBe('succeeded');
  expect(effects).toBe(1);
  expect(peer.requests.filter(({ type }) => type === 'response.item.create')).toHaveLength(0);
});
