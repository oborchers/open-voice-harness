import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonValue, McpSettings } from '@ovh/core/contracts';
import {
  cleanup,
  httpPeer,
  launch,
  outcome,
  put,
  stdioFixture,
  workspace,
  loaded,
} from './mcp-helpers';
import { client, geminiPeer, provider } from './live-tool-helper';
import { startTestRuntime as start } from '../fixtures/runtime';

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

function fixture(
  profile = '',
  ports?: Parameters<typeof start>[1],
  prepare?: (options: ReturnType<typeof workspace>) => void,
) {
  const options = workspace(profile);
  prepare?.(options);
  let names = ['old'];
  let broken = false;
  const completed = Promise.withResolvers<void>();
  const running = Promise.withResolvers<void>();
  const cursors: (string | undefined)[] = [];
  const calls: string[] = [];
  const a = httpPeer({
    listTools(cursor) {
      cursors.push(cursor);
      if (cursor && broken) return null;
      const name = names[cursor ? 1 : 0]!;
      return {
        tools: [
          {
            name,
            inputSchema: {
              type: 'object',
              properties: {},
              required: [],
              additionalProperties: false,
            },
          },
        ],
        ...(names.length === 2 && !cursor ? { nextCursor: 'second' } : {}),
      };
    },
    callGate: completed.promise,
    onCall: () => running.resolve(),
    result: (name) => {
      calls.push(name!);
      return { structuredContent: { tool: name! }, content: [] };
    },
  });
  const b = httpPeer();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.a]
transport="http"
url="${a.url}"
[servers.b]
transport="http"
url="${b.url}"`,
  );
  const app = start(options, ports);
  cleanup.push(() => app.close());
  return {
    app,
    options,
    a,
    b,
    calls,
    cursors,
    running: running.promise,
    finish: completed.resolve,
    reload: (name: string, origin?: string) => reload(app.url, name, origin),
    swap(fail = false) {
      names = ['new', 'last'];
      broken = fail;
    },
  };
}

function reload(app: string, server: string, origin = new URL(app).origin) {
  return fetch(new URL('/v1/settings/mcp/reload-tools', app), {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ server }),
  });
}

test('operator reload uses the configured server and publishes its catalog', async () => {
  const f = fixture();
  const { app, a, b } = f;
  expect((await f.reload('a', 'https://other.invalid')).status).toBe(403);
  expect((await f.reload('missing')).status).toBe(404);
  await loaded(app, 'a', 'b');
  const response = await f.reload('a');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: 'ready',
    tools: [{ name: 'old', qualifiedName: 'a__old', direct: 'next-call', generic: 'next-call' }],
  });
  expect(a.counts.list).toBe(2);
  expect(b.counts.list).toBe(1);
  await f.reload('b');
  const task = app.tools.invoke('mcp_call', { name: 'a__old', arguments: '{}' });
  await f.running;
  f.swap(true);
  expect(await (await f.reload('a')).json()).toEqual({ status: 'failed' });
  expect(await app.mcp.accepts('a__old', {})).toBe(true);
  expect(await app.mcp.accepts('a__new', {})).toBe(false);
  f.swap();
  expect(await (await f.reload('a')).json()).toMatchObject({
    status: 'ready',
    removed: ['old'],
    added: ['new', 'last'],
  });
  expect(await app.mcp.accepts('a__old', {})).toBe(false);
  expect(await app.mcp.accepts('a__last', {})).toBe(true);
  f.finish();
  expect(await task).toMatchObject({ source: 'mcp:a/old' });
  expect(outcome(await task)).toMatchObject({
    status: 'succeeded',
    result: { structuredContent: { tool: 'old' } },
  });
  expect(await app.mcp.invoke('a__new', {})).toEqual({ tool: 'new' });
  expect(f.calls).toEqual(['old', 'new']);
  expect(f.cursors).toEqual([undefined, undefined, undefined, 'second', undefined, 'second']);
  expect(b.counts.list).toBe(2);
});

const gpt = `[profile]
prompt="Catalog fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
`;

test('GPT-Live replaces the direct catalog on the open control channel', async () => {
  const peer = provider((frame, events) => {
    if (frame['type'] === 'session.update')
      events.message(
        JSON.stringify({ type: 'session.updated', client_event_id: frame['event_id'] }),
      );
  });
  let skillPath = '';
  const skillText = '---\nname: alias\ndescription: Fixture skill\n---\nCanonical skill body';
  const f = fixture(
    gpt +
      `[profile.tools]
enabled=["mcp_discover", "mcp_call", "a__old", "a__new", "a__last", "b__echo", "agent_submit", "skills_list", "skill_load"]
[profile.agent_jobs]
agents=["worker"]
[profile.agents.worker]
backend="acp"
harness="codex"
command=${JSON.stringify(process.execPath)}
`,
    { liveSockets: peer.factory },
    ({ home, root }) => {
      skillPath = join(root, 'store', 'canonical.md');
      put(skillPath, skillText);
      const link = join(home, 'skills', 'alias', 'SKILL.md');
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(skillPath, link);
    },
  );
  await f.reload('a');
  await f.reload('b');
  await client(f.app.url, cleanup);
  const started = peer.requests.find((frame) => frame['type'] === 'session.start');
  expect(JSON.stringify(started?.['session'])).toContain('"name":"a__old"');
  const pending = peer.result('old');
  peer.call('old', 'a__old', {});
  await f.running;
  f.swap();
  expect(await (await f.reload('a')).json()).toMatchObject({
    directUpdate: 'current-call',
    tools: [
      { name: 'new', direct: 'current-call', generic: 'current-call' },
      { name: 'last', direct: 'current-call', generic: 'current-call' },
    ],
  });
  const updates = peer.requests.filter((frame) => frame['type'] === 'session.update');
  expect(updates).toHaveLength(1);
  const declarations = JSON.stringify(updates[0]);
  expect(declarations).toContain('"name":"a__new"');
  expect(declarations).toContain('"name":"b__echo"');
  expect(declarations).not.toContain('"name":"a__old"');
  for (const name of ['agent_submit', 'agent_working_folder', 'skills_list', 'skill_load']) {
    expect(JSON.stringify(started?.['session'])).toContain(`"name":"${name}"`);
    expect(declarations).toContain(`"name":"${name}"`);
  }
  expect(
    outcome(
      await f.app.tools.invoke('agent_working_folder', {
        agent: 'worker',
        working_folder: f.options.cwd,
      }),
    ),
  ).toMatchObject({
    status: 'succeeded',
    result: { selection: 'resolved', workingFolder: f.options.cwd },
  });
  expect(
    outcome(await f.app.tools.invoke('skill_load', { name: 'alias', resource: null })),
  ).toMatchObject({
    status: 'succeeded',
    result: { path: skillPath, text: skillText },
  });
  expect(peer.requests.filter((frame) => frame['type'] === 'session.start')).toHaveLength(1);
  expect(peer.requests.filter((frame) => frame['type'] === 'response.create')).toHaveLength(0);
  f.finish();
  expect(resultText((await pending).item.output)).toContain('"tool":"old"');
  const active = peer.result('new');
  peer.call('new', 'a__new', {});
  expect(resultText((await active).item.output)).toContain('"tool":"new"');
  expect(f.calls).toEqual(['old', 'new']);
});

function resultText(output: string): string {
  return (JSON.parse(output) as { external: { text: string } }).external.text;
}

test('GPT-Live client delegation uses the refreshed local dispatcher catalog on its next request', async () => {
  const peer = provider();
  const decision = Promise.withResolvers<string>();
  const modelCatalogs: string[][] = [];
  const f = fixture(
    gpt +
      `delegation="client"
[profile.tools]
enabled=["mcp_discover", "mcp_call", "a__old", "a__new"]
[profile.dispatcher]
adapter="openai-compatible"
model="fixture-dispatcher"
base_url="http://127.0.0.1:1/v1"
`,
    {
      liveSockets: peer.factory,
      dispatcherModel: {
        turn(input) {
          modelCatalogs.push(input.tools.map(({ name }) => name));
          const result = input.exchanges[0]?.results[0];
          if (!result)
            return Promise.resolve({
              text: '',
              finish: 'tools',
              toolCalls: [{ name: 'a__new', input: {} }],
            });
          decision.resolve(result.text);
          return Promise.resolve({ text: 'Task completed.', finish: 'stop', toolCalls: [] });
        },
      },
    },
  );
  await f.reload('a');
  await client(f.app.url, cleanup);
  const started = peer.requests.find((frame) => frame['type'] === 'session.start');
  expect(started?.['session']).toMatchObject({ delegation: { type: 'client' } });
  f.swap();
  expect(await (await f.reload('a')).json()).toMatchObject({
    directUpdate: 'current-call',
    tools: [
      { name: 'new', direct: 'current-call', generic: 'current-call' },
      // The permission for mcp_call covers it without its own name in the list.
      { name: 'last', direct: 'current-call', generic: 'current-call' },
    ],
  });
  expect(modelCatalogs).toEqual([]);
  expect(peer.requests.filter((frame) => frame['type'] === 'session.update')).toHaveLength(0);
  f.finish();
  peer.receive({
    type: 'session.input_transcript.delta',
    delta: 'Use the new tool.',
    start_ms: 0,
    end_ms: 200,
  });
  peer.receive({
    type: 'session.delegation.created',
    delegation: { id: 'tool-round', target: 'client' },
    offset_ms: 1000,
  });
  expect(await decision.promise).toContain('"tool":"new"');
  expect(modelCatalogs[0]).toContain('a__new');
  expect(modelCatalogs[0]).not.toContain('a__old');
  expect(f.calls).toEqual(['new']);
});

for (const model of ['gemini-live-1', 'gemini-3.1-flash-live-preview']) {
  test(`${model} reports only the declarations sent on the open call`, async () => {
    const liveUpdate = model !== 'gemini-3.1-flash-live-preview';
    const peer = geminiPeer();
    const f = fixture(
      `[profile]
prompt="Catalog fixture"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="${model}"
`,
      { liveSockets: peer.factory },
    );
    await f.reload('a');
    await f.reload('b');
    await client(f.app.url, cleanup);
    expect(JSON.stringify(peer.frames.find((frame) => frame.setup)?.setup)).toContain(
      '"name":"a__old"',
    );
    f.swap();
    expect(await (await f.reload('a')).json()).toMatchObject({
      directUpdate: liveUpdate ? 'sent' : 'next-call',
      tools: [
        { name: 'new', direct: liveUpdate ? 'sent' : 'next-call', generic: 'current-call' },
        { name: 'last', direct: liveUpdate ? 'sent' : 'next-call', generic: 'current-call' },
      ],
    });
    const updates = peer.frames.filter(({ event_type }) => event_type === 'interaction.update');
    expect(updates).toHaveLength(liveUpdate ? 1 : 0);
    if (liveUpdate) {
      const names = updates[0]?.tools?.map(({ name }) => name);
      expect(names).toContain('a__new');
      expect(names).toContain('b__echo');
      expect(names).not.toContain('a__old');
    }
    expect(peer.frames.filter((frame) => frame.setup)).toHaveLength(1);
    expect(peer.inputs().filter(({ mode }) => mode === 'queue')).toHaveLength(0);
    f.finish();
    const result = peer.result('new');
    peer.call({
      id: 'new',
      name: liveUpdate ? 'a__new' : 'mcp_call',
      args: liveUpdate ? {} : { name: 'a__new', arguments: '{}' },
    });
    expect(await result).toMatchObject({
      response: { output: { status: 'succeeded', result: { structuredContent: { tool: 'new' } } } },
    });
    expect(f.calls).toEqual(['new']);
  });
}

test.each(['gpt-live', 'gemini-live'] as const)(
  '%s keeps a dispatched tool call and its server selection across a browser reconnect',
  async (adapter) => {
    const gptPeer = provider((frame, events) => {
      if (frame['type'] === 'session.update')
        events.message(
          JSON.stringify({ type: 'session.updated', client_event_id: frame['event_id'] }),
        );
    });
    const gemini = geminiPeer();
    const f =
      adapter === 'gpt-live'
        ? fixture(gpt, { liveSockets: gptPeer.factory })
        : fixture(
            `[profile]
prompt="Reconnect fixture"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-live-1"
`,
            { liveSockets: gemini.factory },
          );
    const invoke = async (id: string, name: string, input: JsonValue = {}) => {
      if (adapter === 'gemini-live') {
        const reply = gemini.result(id);
        gemini.call({ id, name, args: input });
        return (await reply).response.output;
      }
      const reply = gptPeer.result(id);
      gptPeer.call(id, name, input);
      return JSON.parse(resultText((await reply).item.output)) as { status: string };
    };
    const setups = () =>
      adapter === 'gemini-live'
        ? gemini.frames.filter(({ setup }) => setup).length
        : gptPeer.requests.filter((frame) => frame['type'] === 'session.start').length;
    await f.reload('a');
    await f.reload('b');
    const first = await client(f.app.url, cleanup);
    void invoke('held', 'a__old');
    await f.running;
    const address = new URL('/v1/settings/mcp', f.app.url);
    const list = async () => (await (await fetch(address)).json()) as McpSettings;
    const settings = await list();
    const selected = settings.servers.find(({ name }) => name === 'a');
    const changed = await fetch(address.href + '/selection', {
      method: 'PUT',
      headers: { Origin: address.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ server: 'a', selected: false, revision: selected?.selectionRevision }),
    });
    expect(changed.status).toBe(200);
    expect((await f.reload('a')).status).toBe(404);
    expect((await list()).servers).toMatchObject([
      { name: 'a', enabled: true, selected: false },
      { name: 'b', enabled: true, selected: true },
    ]);

    first.ws.close();
    await first.closed;
    const resumed = await client(f.app.url, cleanup, {
      type: 'hello',
      version: 1,
      resumeToken: first.welcome!.resumeToken!,
    });
    // Over WebRTC the new browser brings its own media peer and gets a new provider session.
    expect(resumed.welcome).toMatchObject({
      resumed: true,
      providerGen: first.welcome!.providerGen + 1,
    });
    expect(setups()).toBe(2);
    // The new session is asked to go on. Its voice plays, so the result need not wait for it.
    const { clientGen, providerGen, playbackEpoch } = resumed.welcome!;
    for (const playing of [true, false])
      resumed.ws.send(
        JSON.stringify({
          type: 'media_output',
          clientGen,
          providerGen,
          playbackEpoch,
          playing,
          time: Date.now(),
        }),
      );
    // And the end of the connection tone, which Gemini waits for before it takes what was held.
    resumed.ws.send(
      JSON.stringify({
        type: 'call_start',
        clientGen,
        providerGen,
        playbackEpoch,
        mark: { phase: 'ready_tone_ended', atMs: Date.now(), sinceClickMs: 0 },
      }),
    );
    f.finish();
    // The new session never made the call, so the result reaches it as a quoted message.
    const quoted = () =>
      adapter === 'gemini-live'
        ? gemini
            .inputs()
            .flatMap(({ texts }) => texts)
            // The new session is also told which tools still run, so only the quoted result counts.
            .find((text) => text.includes('a__old') && text.includes('quote'))
        : (gptPeer.requests.find(
            (frame) =>
              frame['type'] === 'session.commentary.append' &&
              String(frame['content']).includes('a__old'),
          )?.['content'] as string | undefined);
    for (let tries = 0; !quoted() && tries < 500; tries++) {
      // Google ends its answer to the request to go on. Until then Gemini takes nothing else.
      if (adapter === 'gemini-live') gemini.status('idle', {});
      await Bun.sleep(10);
    }
    const envelope = JSON.parse(String(quoted())) as { external: { text: string } };
    const { quote } = JSON.parse(envelope.external.text) as { quote: string };
    expect(JSON.parse(quote)).toMatchObject({
      status: 'succeeded',
      result: { structuredContent: { tool: 'old' } },
    });
    expect(f.app.store.calls(f.app.store.events(0)[0]!.sessionId)[0]?.state).toBe('succeeded');
    expect((await invoke('stale-a', 'a__old')).status).not.toBe('succeeded');
    expect(await invoke('still-b', 'b__echo', { text: 'Still available' })).toMatchObject({
      status: 'succeeded',
    });
    expect(f.a.counts.call).toBe(1);
    expect(f.b.counts.call).toBe(1);
  },
  15_000,
);

test.each([false, true])(
  'reload does not start an imported executable before disclosure (deny=%s)',
  async (deny) => {
    const options = workspace();
    const marker = join(options.root, 'started');
    const config = join(options.root, 'codex.toml');
    put(
      config,
      `[mcp_servers.imported]
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([stdioFixture, 'imported', marker])}`,
    );
    put(
      join(options.home, 'mcp.toml'),
      `config_version=1
import_codex=true
codex_path=${JSON.stringify(config)}`,
    );
    if (deny)
      put(
        join(options.home, 'hooks.toml'),
        `config_version=1
[[pre_tool]]
command=${JSON.stringify(process.execPath)}
args=["-e","process.exit(1)"]`,
      );
    const app = launch(options);
    expect(await (await reload(app.url, 'imported')).json()).toEqual(
      deny ? { status: 'denied' } : { status: 'announcement-required', command: process.execPath },
    );
    expect(existsSync(marker)).toBe(false);
    expect(await (await reload(app.url, 'imported')).json()).toMatchObject({
      status: deny ? 'denied' : 'ready',
    });
    expect(existsSync(marker)).toBe(!deny);
  },
);
