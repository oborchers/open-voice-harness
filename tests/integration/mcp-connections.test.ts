import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpSettings, McpSignIn } from '@ovh/core/contracts';
import { applyTransition, previewTransition } from '@ovh/server';
import { cleanup, httpPeer, launch, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';
import { startTestRuntime as start } from '../fixtures/runtime';

const path = '/v1/settings/mcp';
const echo = {
  name: 'echo',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
};
const gpt = `[profile]
prompt="Connection fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="websocket"
responsesModel="gpt-6-luna"
[profile.tools]
enabled=["mcp_discover", "mcp_call", "a__echo", "b__echo"]
`;

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

function settings(url: string) {
  const origin = new URL(url).origin;
  const request = (operation: string, method: string, input: object, from = origin) =>
    fetch(new URL(`${path}/${operation}`, origin), {
      method,
      headers: { Origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  return {
    request,
    save: (server: string, target: string, oauth = false) =>
      request('connection', 'PUT', { server, url: target, oauth }),
    enable: (server: string, enabled: boolean) => request('enabled', 'PUT', { server, enabled }),
    async select(server: string, selected = true) {
      const { selectionRevision } = (await this.list()).servers.find(
        ({ name }) => name === server,
      )!;
      return request('selection', 'PUT', { server, selected, revision: selectionRevision });
    },
    check: (server: string, revision: string) =>
      request('check-saved', 'POST', { server, revision }),
    reload: (server: string) => request('reload-tools', 'POST', { server }),
    list: () => fetch(new URL(path, origin)).then((reply) => reply.json() as Promise<McpSettings>),
  };
}

async function signIn(api: ReturnType<typeof settings>, url: string) {
  const response = await api.request('sign-in', 'POST', { server: 'a' });
  expect(response.status).toBe(200);
  const { authorizationUrl } = (await response.json()) as McpSignIn;
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
  const broker = await fetch(authorizationUrl, { redirect: 'manual' });
  const identity = await fetch(broker.headers.get('location')!, { redirect: 'manual' });
  const callback = new URL(identity.headers.get('location')!);
  const signedIn = await fetch(new URL(callback.pathname + callback.search, url), {
    headers: { Cookie: cookie },
    redirect: 'manual',
  });
  expect(signedIn.headers.get('location')).toBe('/settings/mcp?signin=ok');
}

function fixture() {
  const running = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const a = httpPeer({
    oauth: true,
    tools: [echo],
    onCall: () => running.resolve(),
    callGate: finish.promise,
    result: { structuredContent: { peer: 'A' }, content: [] },
  });
  const b = httpPeer({ tools: [echo], result: { structuredContent: { peer: 'B' }, content: [] } });
  const voice = provider((frame, events) => {
    if (frame['type'] === 'session.update')
      events.message(
        JSON.stringify({ type: 'session.updated', client_event_id: frame['event_id'] }),
      );
  });
  const options = workspace(gpt);
  const open = () => {
    const app = start(options, { liveSockets: voice.factory });
    cleanup.push(() => app.close());
    return { app, api: settings(app.url) };
  };
  const file = join(options.home, 'mcp.toml');
  const config = `config_version=1\n[servers.b]\ntransport="http"\nurl="${b.url}"\n`;
  put(file, config);
  return { a, b, voice, open, running: running.promise, finish: finish.resolve, file, config };
}

async function connectA(
  f: ReturnType<typeof fixture>,
  app: ReturnType<typeof start>,
  api: ReturnType<typeof settings>,
) {
  expect(await (await api.save('a', f.a.url, true)).json()).toEqual({
    saved: true,
    restartRequired: false,
  });
  expect((await api.list()).servers.find(({ name }) => name === 'a')).toMatchObject({
    activeTarget: f.a.url,
    savedTarget: f.a.url,
    source: 'settings',
    enabled: true,
    checked: false,
    selected: false,
  });
  expect(f.a.counts.requests).toBe(0);
  expect((await api.reload('a')).status).toBe(404);
  expect((await api.select('a')).status).toBe(200);
  expect(await (await api.reload('a')).json()).toEqual({ status: 'needs-auth' });
  expect((await api.list()).servers.find(({ name }) => name === 'a')).toMatchObject({
    status: 'needs auth',
    signedIn: false,
  });
  await signIn(api, app.url);
  expect(await (await api.reload('a')).json()).toMatchObject({
    status: 'ready',
    tools: [{ name: 'echo', qualifiedName: 'a__echo', direct: 'next-call', generic: 'next-call' }],
  });
  expect((await api.list()).servers.find(({ name }) => name === 'a')).toMatchObject({
    status: 'ok',
    signedIn: true,
  });
}

function catalog(voice: ReturnType<typeof provider>, type: string) {
  return JSON.stringify(voice.requests.filter((frame) => frame['type'] === type).at(-1));
}

async function call(voice: ReturnType<typeof provider>, id: string, name: string) {
  const outcome = voice.result(id);
  voice.call(id, name, {});
  const output = (await outcome).item;
  expect(output.call_id).toBe(id);
  return (JSON.parse(output.output) as { external: { text: string } }).external.text;
}

test('enable, authenticate, and disable one server while its original voice call finishes', async () => {
  const f = fixture();
  const { app, api } = f.open();
  await connectA(f, app, api);
  await api.reload('b');
  const link = await client(app.url, cleanup);
  expect(catalog(f.voice, 'session.start')).toContain('"name":"a__echo"');
  expect(catalog(f.voice, 'session.start')).toContain('"name":"b__echo"');
  expect((await api.list()).servers.find(({ name }) => name === 'a')?.tools).toEqual([
    { name: 'echo', qualifiedName: 'a__echo', direct: 'current-call', generic: 'current-call' },
  ]);
  const held = call(f.voice, 'held-a', 'a__echo');
  await f.running;
  expect(await (await api.save('a', f.b.url)).json()).toEqual({
    saved: true,
    restartRequired: true,
  });
  const changed = (await api.list()).servers.find(({ name }) => name === 'a');
  expect(changed).toMatchObject({
    activeTarget: f.a.url,
    savedTarget: f.b.url,
    restartRequired: true,
    selected: true,
    selectedAfterRestart: false,
  });
  const bInitialized = f.b.counts.initialize;
  expect(await (await api.check('a', changed!.savedRevision!)).json()).toEqual({
    status: 'ok',
    target: f.b.url,
  });
  expect(f.b.counts.initialize).toBe(bInitialized + 1);
  expect(await (await api.reload('a')).json()).toMatchObject({ status: 'ready' });
  expect(f.b.counts.initialize).toBe(bInitialized + 1);

  expect(await (await api.enable('a', false)).json()).toMatchObject({
    saved: true,
    restartRequired: true,
    tools: { status: 'ready', directUpdate: 'current-call' },
  });
  expect(catalog(f.voice, 'session.update')).not.toContain('"name":"a__echo"');
  expect(catalog(f.voice, 'session.update')).toContain('"name":"b__echo"');
  expect((await api.list()).servers.find(({ name }) => name === 'a')?.tools).toEqual([
    { name: 'echo', qualifiedName: 'a__echo', direct: 'unavailable', generic: 'unavailable' },
  ]);
  expect((await api.reload('a')).status).toBe(404);
  expect(await app.mcp.accepts('a__echo', {})).toBe(false);
  expect(await app.mcp.discover('a')).toEqual({ status: 'unavailable' });
  expect(await app.mcp.accepts('b__echo', {})).toBe(true);
  f.finish();
  expect(await held).toContain('"peer":"A"');
  expect(await app.mcp.invoke('a__echo', {})).toMatchObject({ status: 'unavailable' });
  expect(await call(f.voice, 'only-b', 'b__echo')).toContain('"peer":"B"');
  expect(f.a.counts.call).toBe(1);
  expect(f.b.counts.call).toBe(1);
  expect(readFileSync(f.file, 'utf8')).toBe(f.config);
  link.ws.close();
  await link.closed;
  app.close();

  const restarted = f.open();
  expect((await restarted.api.list()).servers.find(({ name }) => name === 'a')).toMatchObject({
    enabled: false,
    selected: false,
    activeTarget: f.b.url,
    savedTarget: f.b.url,
    restartRequired: false,
  });
  expect((await restarted.api.reload('a')).status).toBe(404);
  expect(await (await restarted.api.enable('a', true)).json()).toEqual({
    saved: true,
    restartRequired: false,
  });
  expect((await restarted.api.reload('a')).status).toBe(404);
  expect(
    (
      await restarted.api.request('selection', 'PUT', {
        server: 'a',
        selected: true,
        revision: changed!.selectionRevision,
      })
    ).status,
  ).toBe(409);
  expect((await restarted.api.select('a')).status).toBe(200);
  await restarted.api.reload('a');
  await restarted.api.reload('b');
  await client(restarted.app.url, cleanup);
  expect(catalog(f.voice, 'session.start')).toContain('"name":"a__echo"');
  expect(await call(f.voice, 'new-a', 'a__echo')).toContain('"peer":"B"');
  expect(f.a.counts.call).toBe(1);
  expect(f.b.counts.call).toBe(2);
});

test('checking a stale saved address contacts neither the displayed target nor its replacement', async () => {
  const a = httpPeer();
  const b = httpPeer();
  const c = httpPeer();
  const app = launch(workspace());
  const first = settings(app.url);
  const second = settings(app.url);
  expect((await first.save('service', a.url)).status).toBe(200);
  expect((await first.save('service', b.url)).status).toBe(200);
  const displayed = (await first.list()).servers[0]!;
  expect(displayed).toMatchObject({
    activeTarget: a.url,
    savedTarget: b.url,
    restartRequired: true,
  });
  expect((await second.save('service', c.url)).status).toBe(200);

  const stale = await first.check('service', displayed.savedRevision!);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({
    error: 'The saved connection changed. Refresh status and select it again.',
  });
  expect(a.counts.initialize).toBe(0);
  expect(b.counts.initialize).toBe(0);
  expect(c.counts.initialize).toBe(0);

  const refreshed = (await first.list()).servers[0]!;
  expect(await (await first.check('service', refreshed.savedRevision!)).json()).toEqual({
    status: 'ok',
    target: c.url,
  });
  expect(c.counts.initialize).toBe(1);
});

test('operator writes require same origin, keep imported files intact, and preserve the active server selection', async () => {
  const peer = httpPeer({ tools: [echo] });
  const options = workspace('[profile]\nmcp_servers=["configured"]');
  const file = join(options.home, 'mcp.toml');
  const config = `config_version=1\n[servers.configured]\ntransport="http"\nurl="${peer.url}"\n`;
  put(file, config);
  const api = settings(launch(options).url);
  expect(
    (
      await api.request(
        'connection',
        'PUT',
        { server: 'new', url: peer.url },
        'https://other.invalid',
      )
    ).status,
  ).toBe(403);
  expect((await api.save('bad', 'file:///local.test')).status).toBe(400);
  expect((await api.save('configured', peer.url)).status).toBe(400);
  expect((await api.save('new', peer.url)).status).toBe(200);
  expect((await api.list()).servers.find(({ name }) => name === 'new')).toMatchObject({
    selected: false,
  });
  expect((await api.reload('new')).status).toBe(404);
  expect((await api.reload('configured')).status).toBe(200);
  expect(readFileSync(file, 'utf8')).toBe(config);
});

test('one selection on a migrated workspace keeps the source and other folder selections intact', async () => {
  const peer = httpPeer({ tools: [echo] });
  const options = workspace();
  const source = join(options.home, 'profiles', 'example', 'profile.toml');
  const original =
    'config_version=1\n[profile]\nmcp_servers=["existing"]\n[profile.live]\nadapter="fake"\n';
  put(source, original);
  put(
    join(options.home, 'mcp.toml'),
    'config_version=1\n' +
      ['existing', 'chosen', 'excluded']
        .map((name) => `[servers.${name}]\ntransport="http"\nurl="${peer.url}"\n`)
        .join(''),
  );
  const plan = /ovh migrate apply ([a-z0-9_-]+\.[0-9a-f]{64})/i.exec(
    previewTransition({ ...options, profile: 'example' }),
  )![1]!;
  expect(applyTransition(options, plan)).toContain('imported');
  const app = launch(options);
  const api = settings(app.url);
  expect(
    (
      await api.request('selection', 'PUT', {
        server: 'chosen',
        selected: true,
        revision: '0'.repeat(64),
      })
    ).status,
  ).toBe(409);
  expect((await api.list()).servers.find(({ name }) => name === 'chosen')).toMatchObject({
    selected: false,
  });
  expect((await api.select('chosen')).status).toBe(200);
  expect(
    (await api.list()).servers.filter(({ selected }) => selected).map(({ name }) => name),
  ).toEqual(['existing', 'chosen']);
  expect((await api.reload('excluded')).status).toBe(404);
  const other = workspace(original);
  app.close();
  const otherOptions = { ...options, cwd: other.cwd, profile: 'example' };
  const otherApp = launch(otherOptions);
  const otherServers = (await settings(otherApp.url).list()).servers;
  expect(otherServers.filter(({ selected }) => selected).map(({ name }) => name)).toEqual([
    'existing',
  ]);
  expect(readFileSync(source, 'utf8')).toBe(original);
});
