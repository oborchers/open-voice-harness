/** The tools of connected servers are offered directly from the start of a conversation. */
import { afterEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import type { JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import {
  cleanup,
  httpPeer,
  launch,
  loaded,
  outcome,
  put,
  stdioFixture,
  workspace,
} from './mcp-helpers';

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

const gpt = `[profile]
prompt="Offer fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
`;
const gemini = `[profile]
prompt="Offer fixture"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-live-1"
transport="websocket"
`;

/** A field that may be left out and no `additionalProperties`, like most real servers. */
const ask = {
  name: 'ask_session',
  description: 'Ask a running session.',
  inputSchema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      session: { type: 'string', description: 'Name of the session.' },
      wait: { type: 'integer', description: 'Seconds to wait for the answer.' },
    },
    required: ['session'],
  },
};
function small(count: number, filler = 0) {
  return Array.from({ length: count }, (_, index) => ({
    name: `tool_${index}`,
    description: 'Reads one record. ' + 'detail '.repeat(filler),
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  }));
}
function servers(options: ReturnType<typeof workspace>, urls: Record<string, string>, extra = '') {
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n${extra}` +
      Object.entries(urls)
        .map(([name, url]) => `[servers.${name}]\ntransport="http"\nurl="${url}"\n`)
        .join(''),
  );
}
async function until(done: () => boolean) {
  for (let tries = 0; !done() && tries < 1000; tries++) await Bun.sleep(5);
  expect(done()).toBe(true);
}
interface Declared {
  name: string;
  description?: string;
  parameters?: JsonValue;
  parametersJsonSchema?: JsonValue;
}

/** Starts a call once the catalogs are read and returns what the provider was offered. */
function startOffer(adapter: 'gpt' | 'gemini', options: ReturnType<typeof workspace>) {
  const openai = provider();
  const google = geminiPeer();
  const app = start(options, {
    liveSockets: adapter === 'gpt' ? openai.factory : google.factory,
  });
  cleanup.push(() => app.close());
  return {
    app,
    async call(...names: string[]): Promise<Declared[]> {
      await loaded(app, ...names);
      await client(app.url, cleanup);
      if (adapter === 'gemini') {
        const setup = google.frames.find((frame) => frame.setup)!.setup as {
          tools: { functionDeclarations: Declared[] }[];
        };
        return setup.tools[0]!.functionDeclarations;
      }
      const started = openai.requests.find((frame) => frame['type'] === 'session.start') as {
        session: { delegation: { responses: { tools: Declared[] } } };
      };
      return started.session.delegation.responses.tools;
    },
  };
}
const connected = (tools: Declared[]) => tools.filter(({ name }) => name?.includes('__'));

test.each(['gpt', 'gemini'] as const)(
  '%s is offered an optional field and its description without a search',
  async (adapter) => {
    const options = workspace(adapter === 'gpt' ? gpt : gemini);
    servers(options, { desk: httpPeer({ tools: [ask] }).url });
    const tools = await startOffer(adapter, options).call('desk');
    const offered = tools.find(({ name }) => name === 'desk__ask_session')!;
    expect(offered.parameters ?? offered.parametersJsonSchema).toEqual({
      type: 'object',
      properties: ask.inputSchema.properties,
      required: ['session'],
    });
    if (adapter === 'gpt') expect(offered).toMatchObject({ strict: false });
  },
);

const search = (tools: Declared[]) =>
  tools.find(({ name }) => name === 'mcp_discover')!.description!;

test.each(['gpt', 'gemini'] as const)(
  '%s is told which servers have tools that are not declared',
  async (adapter) => {
    const options = workspace(adapter === 'gpt' ? gpt : gemini);
    const about = 'Stock and shipments of the warehouse. ' + 'More words. '.repeat(40);
    const warehouse = httpPeer({ tools: small(60, 40), instructions: about });
    servers(options, { warehouse: warehouse.url, desk: httpPeer({ tools: [ask] }).url });
    const tools = await startOffer(adapter, options).call('warehouse', 'desk');
    expect(connected(tools).map(({ name }) => name)).toEqual(['desk__ask_session']);
    const description = search(tools);
    expect(description).toContain('More tools are not declared: warehouse (60).');
    expect(description).not.toContain('desk (');
    // The server's own words are marked as external content and cut.
    expect(description).toContain('warehouse describes itself: {"id":');
    expect(description).toContain('"kind":"tool_description"');
    expect(description).toContain('"source":"mcp:warehouse"');
    expect(description).toContain('Stock and shipments of the warehouse.');
    expect(description).not.toContain(about);
    expect(description.length).toBeLessThan(1500);
  },
);

test('nothing is announced as missing while every tool is declared', async () => {
  const options = workspace(gpt);
  servers(options, { desk: httpPeer({ tools: [ask], instructions: 'The desk.' }).url });
  const tools = await startOffer('gpt', options).call('desk');
  expect(search(tools)).not.toContain('not declared');
});

test('a large catalog that arrives during a call is announced with the next replacement', async () => {
  const listed = Promise.withResolvers<void>();
  const peer = geminiPeer();
  const options = workspace(gemini);
  const warehouse = httpPeer({ tools: small(60, 40), listGate: listed.promise });
  servers(options, { warehouse: warehouse.url });
  const app = start(options, { liveSockets: peer.factory });
  cleanup.push(() => app.close());
  await client(app.url, cleanup);
  expect(JSON.stringify(peer.frames)).not.toContain('not declared');
  listed.resolve();
  await until(() => JSON.stringify(peer.frames.at(-1)).includes('warehouse (60)'));
  expect(peer.frames.at(-1)!.contextUpdate).toBeDefined();
});

test('19 small tools are all offered', async () => {
  const options = workspace(gpt);
  servers(options, { desk: httpPeer({ tools: small(19) }).url });
  const tools = await startOffer('gpt', options).call('desk');
  expect(connected(tools)).toHaveLength(19);
});

test('the tools of OVH are complete and first, however much connected servers bring', async () => {
  const alone = await startOffer('gpt', workspace(gpt)).call();
  const options = workspace(gpt);
  const urls = Object.fromEntries(
    ['first', 'second', 'third'].map((name) => [name, httpPeer({ tools: small(60, 40) }).url]),
  );
  servers(options, { ...urls, fourth: httpPeer({ tools: small(3) }).url });
  const tools = await startOffer('gpt', options).call(...Object.keys(urls), 'fourth');
  const own = tools.slice(
    0,
    tools.findIndex(({ name }) => name?.includes('__')),
  );
  for (const { name } of alone) expect(own.map((tool) => tool.name)).toContain(name);
  expect(tools.slice(own.length)).toEqual(connected(tools));
  // Only a whole catalog that fits is declared, and the total stays within both limits.
  expect(connected(tools).map(({ name }) => name)).toEqual(
    small(3).map(({ name }) => `fourth__${name}`),
  );
  expect(tools.length).toBeLessThanOrEqual(128);
});

/** A reference has no direct declaration, so only mcp_call reaches this tool. */
const referring = {
  name: 'file_ticket',
  inputSchema: {
    type: 'object',
    properties: { ticket: { $ref: '#/$defs/ticket' } },
    $defs: { ticket: { type: 'string' } },
  },
};
const offersCall = (tools: Declared[]) => tools.some(({ name }) => name === 'mcp_call');

test.each(['gpt', 'gemini'] as const)(
  '%s is offered mcp_call only while a tool has no declaration of its own',
  async (adapter) => {
    const provider = adapter === 'gpt' ? gpt : gemini;
    const declared = workspace(provider);
    servers(declared, { desk: httpPeer({ tools: [ask] }).url });
    expect(offersCall(await startOffer(adapter, declared).call('desk'))).toBe(false);
    const unfit = workspace(provider);
    servers(unfit, { desk: httpPeer({ tools: [ask, referring] }).url });
    expect(offersCall(await startOffer(adapter, unfit).call('desk'))).toBe(true);
    const large = workspace(provider);
    servers(large, { warehouse: httpPeer({ tools: small(60, 40) }).url });
    expect(offersCall(await startOffer(adapter, large).call('warehouse'))).toBe(true);
  },
);

test('a provider that cannot change the offer keeps mcp_call for what arrives later', async () => {
  // Every provider takes this schema, so the tool itself is declared.
  const closed = { type: 'object', properties: {}, required: [], additionalProperties: false };
  const options = workspace();
  servers(options, { desk: httpPeer({ tools: [{ name: 'ping', inputSchema: closed }] }).url });
  const connects: string[][] = [];
  const app = start(options, {
    live: () => {
      const fake = new FakeLive();
      const connect = fake.connect.bind(fake);
      fake.connect = (input) => {
        connects.push((input.tools ?? []).map(({ name }) => name));
        connect(input);
      };
      return fake;
    },
  });
  cleanup.push(() => app.close());
  await loaded(app, 'desk');
  await client(app.url, cleanup);
  await until(() => connects.length > 0);
  for (const name of ['mcp_call', 'desk__ping']) expect(connects[0]).toContain(name);
});

test('a model that takes no tool change keeps mcp_call for what arrives later', async () => {
  const options = workspace(gemini.replace('gemini-live-1', 'gemini-3.1-flash-live-preview'));
  servers(options, { desk: httpPeer({ tools: [ask] }).url });
  const tools = await startOffer('gemini', options).call('desk');
  expect(tools.map(({ name }) => name)).toContain('desk__ask_session');
  expect(offersCall(tools)).toBe(true);
});

test('mcp_call joins the running call with a tool that needs it', async () => {
  const listed = Promise.withResolvers<void>();
  const peer = geminiPeer();
  const options = workspace(gemini);
  servers(options, { desk: httpPeer({ tools: [referring], listGate: listed.promise }).url });
  const app = start(options, { liveSockets: peer.factory });
  cleanup.push(() => app.close());
  await client(app.url, cleanup);
  expect(JSON.stringify(peer.frames)).not.toContain('"name":"mcp_call"');
  listed.resolve();
  await until(() => JSON.stringify(peer.frames.at(-1)).includes('"name":"mcp_call"'));
  expect(peer.frames.at(-1)!.contextUpdate).toBeDefined();
});

test('the permission for mcp_call covers the direct tools', async () => {
  const options = workspace(gpt + '[profile.tools]\nenabled=["mcp_discover","mcp_call"]');
  servers(options, { desk: httpPeer({ tools: [ask] }).url });
  const tools = await startOffer('gpt', options).call('desk');
  expect(tools.map(({ name }) => name)).toEqual(['mcp_discover', 'desk__ask_session']);
});

test('a tool that the profile does not allow takes no room from one that it does', async () => {
  const options = workspace(gpt + '[profile.tools]\nenabled=["mcp_discover","desk__tool_0"]');
  servers(options, { desk: httpPeer({ tools: small(60, 40) }).url });
  const tools = await startOffer('gpt', options).call('desk');
  expect(connected(tools).map(({ name }) => name)).toEqual(['desk__tool_0']);
});

test('a direct call with wrong arguments names the field', async () => {
  const options = workspace();
  const peer = httpPeer({ tools: [ask] });
  servers(options, { desk: peer.url });
  const app = launch(options);
  await loaded(app, 'desk');
  const reply = await app.tools.invoke('desk__ask_session', { wait: 1 });
  expect(reply.text).toContain('missing required field \\"session\\"');
  expect(peer.counts.call).toBe(0);
});

test('a catalog that arrives between connect and ready is sent once the call is ready', async () => {
  const listed = Promise.withResolvers<void>();
  const peer = geminiPeer(() => true);
  const options = workspace(gemini);
  servers(options, { desk: httpPeer({ tools: [ask], listGate: listed.promise }).url });
  const app = start(options, { liveSockets: peer.factory });
  cleanup.push(() => app.close());
  const voice = client(app.url, cleanup);
  await until(() => peer.frames.some((frame) => frame.setup !== undefined));
  expect(JSON.stringify(peer.frames)).not.toContain('desk__ask_session');
  listed.resolve();
  await loaded(app, 'desk');
  peer.emit({ setupComplete: {} });
  await voice;
  await until(() => JSON.stringify(peer.frames.at(-1)).includes('desk__ask_session'));
  expect(peer.frames.at(-1)!.contextUpdate).toBeDefined();
  // The log of the offer shows what joined.
  const recorded = app.store.events(0).filter(({ type }) => type === 'provider.tools');
  expect(recorded.at(-1)!.data).toEqual({
    added: ['desk__ask_session'],
    removed: [],
    status: 'sent',
  });
});

test('a catalog that arrives during a provider renewal is sent afterwards', async () => {
  const listed = Promise.withResolvers<void>();
  let held = false;
  const peer = geminiPeer(() => held);
  const options = workspace(gemini);
  servers(options, { desk: httpPeer({ tools: [ask], listGate: listed.promise }).url });
  const app = start(options, { liveSockets: peer.factory });
  cleanup.push(() => app.close());
  await client(app.url, cleanup);
  held = true;
  // Recent speech, so the call may renew, followed by the end of the model turn.
  peer.emit({ serverContent: { inputTranscription: { text: 'Hello' } } });
  peer.emit({ serverContent: { turnComplete: true } });
  peer.emit({ sessionResumptionUpdate: { resumable: true, newHandle: 'fixture-handle' } });
  peer.emit({ goAway: { timeLeft: '1s' } });
  await until(() => peer.frames.filter((frame) => frame.setup).length === 2);
  listed.resolve();
  await loaded(app, 'desk');
  await Bun.sleep(20);
  expect(JSON.stringify(peer.frames)).not.toContain('desk__ask_session');
  peer.emit({ setupComplete: {} });
  await until(() => JSON.stringify(peer.frames.at(-1)).includes('desk__ask_session'));
  expect(peer.frames.at(-1)!.contextUpdate).toBeDefined();
});

test('a server that never answers does not delay the start of a call', async () => {
  const options = workspace(gpt);
  servers(options, { stuck: httpPeer({ hang: true }).url });
  const peer = provider();
  const began = performance.now();
  const app = start(options, { liveSockets: peer.factory });
  cleanup.push(() => app.close());
  await client(app.url, cleanup);
  expect(performance.now() - began).toBeLessThan(3000);
});

test('an imported executable is not started and keeps its announcement', async () => {
  const options = workspace();
  const marker = join(options.root, 'started');
  const config = join(options.root, 'codex.toml');
  put(
    config,
    `[mcp_servers.imported]
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([stdioFixture, 'imported', marker])}`,
  );
  servers(options, {}, `import_codex=true\ncodex_path=${JSON.stringify(config)}\n`);
  const app = launch(options);
  await Bun.sleep(100);
  expect(existsSync(marker)).toBe(false);
  expect(await app.mcp.load('imported')).toMatchObject({ status: 'announcement required' });
});

test('a catalog read with another account is never offered', async () => {
  const options = workspace();
  const grant = join(options.home, 'state/oauth/desk.json');
  let lists = 0;
  const peer = httpPeer({
    listTools: () => {
      const name = lists++ ? 'second_account' : 'first_account';
      // Another program signs in to another account while the first catalog is on its way.
      if (name === 'first_account') signIn('second');
      const closed = { type: 'object', properties: {}, required: [], additionalProperties: false };
      return { tools: [{ name, inputSchema: closed }] };
    },
  });
  const signIn = (account: string) =>
    put(
      grant,
      JSON.stringify({
        resource: peer.url,
        accountId: account,
        tokens: { access_token: account, token_type: 'Bearer' },
      }),
    );
  signIn('first');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.desk]\ntransport="http"\nurl="${peer.url}"\noauth=true\n`,
  );
  const app = launch(options);
  const offered = new Set<string>();
  const connectedNames = () =>
    app.tools
      .definitions()
      .map(({ name }) => name)
      .filter((name) => name.startsWith('desk__'));
  await until(() => {
    for (const name of connectedNames()) offered.add(name);
    return offered.has('desk__second_account');
  });
  expect([...offered]).toEqual(['desk__second_account']);
});

test('a page read with another account never replaces the catalog', async () => {
  const options = workspace();
  const grant = join(options.home, 'state/oauth/desk.json');
  let name = 'first_account';
  let switching = false;
  const peer = httpPeer({
    listTools: () => {
      if (switching) signIn('second');
      return { tools: [{ name, inputSchema: { type: 'object' } }] };
    },
  });
  const signIn = (account: string) =>
    put(
      grant,
      JSON.stringify({
        resource: peer.url,
        accountId: account,
        tokens: { access_token: account, token_type: 'Bearer' },
      }),
    );
  signIn('first');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.desk]\ntransport="http"\nurl="${peer.url}"\noauth=true\n`,
  );
  const app = launch(options);
  await loaded(app, 'desk');
  [name, switching] = ['stale_page', true];
  expect(await app.mcp.load('desk')).toMatchObject({ status: 'catalog changed' });
});

test.each(['gpt', 'gemini'] as const)(
  '%s gets the found tool into its offer before the search result and can call it',
  async (adapter) => {
    const options = workspace(adapter === 'gpt' ? gpt : gemini);
    const warehouse = httpPeer({ tools: small(60, 40) });
    servers(options, { warehouse: warehouse.url });
    const openai = provider();
    const google = geminiPeer();
    const app = start(options, {
      liveSockets: adapter === 'gpt' ? openai.factory : google.factory,
    });
    cleanup.push(() => app.close());
    await loaded(app, 'warehouse');
    await client(app.url, cleanup);
    const frames = adapter === 'gpt' ? openai.requests : google.frames;
    const result = adapter === 'gpt' ? openai.result('search') : google.result('search');
    const before = frames.length;
    if (adapter === 'gpt') openai.call('search', 'mcp_discover', { query: 'tool_7' });
    else google.call({ id: 'search', name: 'mcp_discover', args: { query: 'tool_7' } });
    const text = JSON.stringify(await result);
    const sent = frames.slice(before).map((frame) => JSON.stringify(frame));
    const update = sent.findIndex((frame) => frame.includes('"name":"warehouse__tool_7"'));
    // The result frame of each provider, not the declarations that also speak of a search.
    const kind = adapter === 'gpt' ? '"response.item.create"' : '"toolResponse"';
    const answer = sent.findIndex((frame) => frame.includes(kind));
    expect(update).toBeGreaterThanOrEqual(0);
    expect(update).toBeLessThan(answer);
    expect(text).toContain('direct');
    expect(text).not.toContain('\\"call\\":\\"mcp_call');
    const called = adapter === 'gpt' ? openai.result('use') : google.result('use');
    if (adapter === 'gpt') openai.call('use', 'warehouse__tool_7', { id: 'r1' });
    else google.call({ id: 'use', name: 'warehouse__tool_7', args: { id: 'r1' } });
    await called;
    expect(warehouse.counts.call).toBe(1);
  },
  20_000,
);

test('a search without a match says how to search again and lists a short catalog', async () => {
  const options = workspace();
  servers(options, { desk: httpPeer({ tools: [ask] }).url });
  const app = launch(options);
  await loaded(app, 'desk');
  expect(await app.mcp.discover({ query: 'Lieferschein' })).toMatchObject({
    total: 0,
    hits: [],
    next: expect.stringContaining('mostly English') as string,
    names: ['desk__ask_session'],
    servers: [{ name: 'desk', status: 'ready', tools: 1 }],
  });
});

test('a search waits only briefly for a catalog and reports that it is loading', async () => {
  const listed = Promise.withResolvers<void>();
  cleanup.push(listed.resolve);
  const options = workspace();
  servers(options, {
    desk: httpPeer({ tools: [ask] }).url,
    slow: httpPeer({ tools: [ask], listGate: listed.promise }).url,
  });
  const app = launch(options);
  await loaded(app, 'desk');
  expect(await app.mcp.discover({ query: 'session' })).toMatchObject({
    total: 1,
    hits: [{ name: 'desk__ask_session' }],
    servers: [{ name: 'desk' }, { name: 'slow', status: 'loading' }],
  });
  listed.resolve();
  await loaded(app, 'slow');
  expect(await app.mcp.discover({ query: 'session' })).toMatchObject({ total: 2 });
}, 20_000);

test('a typed turn can call in its next step what its search found', async () => {
  const options = workspace();
  const warehouse = httpPeer({ tools: small(60, 40) });
  servers(options, { warehouse: warehouse.url });
  const offered: boolean[] = [];
  const generic: boolean[] = [];
  const answered = Promise.withResolvers<void>();
  const app = start(options, {
    textModel: {
      turn(input) {
        offered.push(input.tools.some(({ name }) => name === 'warehouse__tool_7'));
        generic.push(input.tools.some(({ name }) => name === 'mcp_call'));
        const calls = [
          { name: 'mcp_discover', input: { query: 'tool_7' } },
          { name: 'warehouse__tool_7', input: { id: 'r1' } },
        ];
        const call = calls[input.exchanges.length];
        if (!call) answered.resolve();
        return Promise.resolve(
          call
            ? { text: '', finish: 'tools' as const, toolCalls: [call] }
            : { text: 'Done', finish: 'stop' as const, toolCalls: [] },
        );
      },
    },
  });
  cleanup.push(() => app.close());
  await loaded(app, 'warehouse');
  const id = conversationId(app.store.events(0)[0]!.sessionId);
  const response = await fetch(new URL(`/v1/conversations/${id}/messages`, app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'search' },
    body: JSON.stringify({ text: 'Read record r1.' }),
  });
  expect(response.status).toBe(200);
  await answered.promise;
  expect(offered).toEqual([false, true, true]);
  // The rest of the catalog still has no declaration.
  expect(generic).toEqual([true, true, true]);
  expect(warehouse.counts.call).toBe(1);
});

test('a typed turn has no mcp_call while every tool is declared', async () => {
  const options = workspaceWithDesk();
  const seen = Promise.withResolvers<string[]>();
  const app = start(options, {
    textModel: {
      turn(input) {
        seen.resolve(input.tools.map(({ name }) => name));
        return Promise.resolve({ text: 'Done', finish: 'stop' as const, toolCalls: [] });
      },
    },
  });
  cleanup.push(() => app.close());
  await loaded(app, 'desk');
  const id = conversationId(app.store.events(0)[0]!.sessionId);
  await fetch(new URL(`/v1/conversations/${id}/messages`, app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ask' },
    body: JSON.stringify({ text: 'Ask a session.' }),
  });
  const names = await seen.promise;
  expect(names).toContain('desk__ask_session');
  expect(names).not.toContain('mcp_call');
});

test('a model that asks for the names of a slow server is not kept waiting', async () => {
  const listed = Promise.withResolvers<void>();
  cleanup.push(listed.resolve);
  const options = workspace();
  servers(options, { slow: httpPeer({ tools: [ask], listGate: listed.promise }).url });
  const app = launch(options);
  const answered = await app.mcp.discover({ server: 'slow', query: '' }, undefined, {
    taskCallId: 'call_model',
  });
  expect(answered).toMatchObject({ servers: [{ name: 'slow', status: 'loading' }] });
  // A call without a model waits for the catalog, so it only ends once the server answers.
  const own = app.mcp.load('slow');
  listed.resolve();
  expect(await own).toMatchObject({ total: 1 });
}, 20_000);

test('a name that no server has gets the same answer through mcp_call', async () => {
  const app = launch(workspaceWithDesk());
  await loaded(app, 'desk');
  const reply = await app.tools.invoke('mcp_call', { name: 'missing', arguments: '{}' });
  expect(outcome(reply).result).toMatchObject({
    status: 'failed',
    delivery: 'not_sent',
    next: expect.stringContaining('mcp_discover') as string,
  });
});
function workspaceWithDesk() {
  const options = workspace();
  servers(options, { desk: httpPeer({ tools: [ask] }).url });
  return options;
}
