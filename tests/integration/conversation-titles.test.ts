import { afterEach, expect, spyOn, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import { encodeAudio } from '@ovh/core/contracts';
import { readUsage } from '@ovh/server';
import type {
  Conversation,
  ConversationPage,
  ConversationSelection,
  ConversationUsage,
  ConversationView,
  AudioWelcome,
  CostWarnings,
  LiveSocketEvents,
  ModelHttp,
  SecretSlotList,
  TypedMessage,
} from '@ovh/core/contracts';
import { clock } from '../../packages/server/src/platform/runtime';
import { startTestRuntime } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const conversations = '/v1/conversations';
const greeting = 'Hallo, hörst du mich?';
type App = ReturnType<typeof startTestRuntime>;

function request(app: App, suffix = '', method = 'GET', body?: object) {
  return fetch(new URL(conversations + suffix, app.url), {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function view(app: App, id: string) {
  return (await (await request(app, '/' + id)).json()) as ConversationView;
}
async function create(app: App, reuse = false) {
  const response = await request(app, reuse ? '?reuseEmpty=true' : '', 'POST');
  expect(response.status).toBe(200);
  return ((await response.json()) as ConversationSelection).conversation;
}
async function rename(app: App, id: string, title: string) {
  const response = await request(app, '/' + id, 'PATCH', { title });
  expect(response.status).toBe(200);
  return (await response.json()) as Conversation;
}

test('renaming another history preserves selection, rejects blank input and survives restart', async () => {
  const options = workspace();
  let app = startTestRuntime(options);
  try {
    const a = app.store.conversations.selected(options.cwd)!;
    const b = await create(app);
    for (const id of [a, b.sessionId])
      app.store.transcript(id, {
        role: 'user',
        text: greeting,
        origin: 'typed',
        hearing: 'received',
      });
    expect((await request(app, '/' + conversationId(a) + '/resume', 'POST')).status).toBe(200);
    const before = await view(app, b.id);
    expect((await rename(app, b.id, '  Druckerei  ')).title).toBe('Druckerei');
    expect((await request(app, '/' + b.id, 'PATCH', { title: '  ' })).status).toBe(400);
    expect((await view(app, b.id)).entries).toEqual(before.entries);
    app.close();
    app = startTestRuntime(options);
    const page = (await (await request(app)).json()) as ConversationPage;
    expect(page.selectedId).toBe(conversationId(a));
    expect(page.conversations.map(({ title }) => title)).toEqual(['Druckerei', greeting]);
  } finally {
    app.close();
  }
});

test('server reuses a blank conversation and creates a fresh one for a populated New conversation', async () => {
  const options = workspace();
  const app = startTestRuntime(options);
  try {
    const a = await create(app, true);
    expect((await create(app, true)).id).toBe(a.id);
    app.store.transcript(a.sessionId, {
      role: 'user',
      text: 'Previous question',
      origin: 'typed',
      hearing: 'received',
    });
    await rename(app, a.id, 'New conversation');
    const b = await create(app, true);
    expect(b.id).not.toBe(a.id);
    expect((await view(app, b.id)).entries).toEqual([]);
    expect((await view(app, a.id)).conversation.title).toBe('New conversation');
  } finally {
    app.close();
  }
});

const textRoute = `
[profile.dispatcher]
adapter="openai-compatible"
api="chat-completions"
base_url="http://127.0.0.1:1/v1"
api_key="env:OVH_FIXTURE_KEY"
model="fixture-title"
context_window_tokens=4096
max_output_tokens=64
input_cost_per_token=0.000001
output_cost_per_token=0.000002
`;
function secrets() {
  return {
    registry: new Map([
      [
        'env',
        {
          get: () => Promise.resolve('fixture-credential'),
          set: () => Promise.resolve(),
        },
      ],
    ]),
  };
}
function modelUrl(url: Request | URL | string): URL {
  return new URL(url instanceof Request ? url.url : url);
}
function modelBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON model request');
  return JSON.parse(init.body) as Record<string, unknown>;
}
function titledPeer(
  result: Promise<string> | string | ((request: number) => Promise<string> | string),
  usage = true,
) {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const http: ModelHttp = async (url, init) => {
    requests.push({
      path: modelUrl(url).pathname,
      body: modelBody(init),
    });
    const text = await (typeof result === 'function' ? result(requests.length) : result);
    return Response.json({
      id: 'fixture-title',
      model: 'fixture-title',
      created: 1,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      ...(usage ? { usage: { prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 } } : {}),
    });
  };
  return { http, requests };
}
async function credentialUses(app: App) {
  const response = await fetch(new URL('/v1/settings/secrets', app.url));
  expect(response.status).toBe(200);
  return ((await response.json()) as SecretSlotList).providers!;
}

function titleUsage(options: ReturnType<typeof workspace>) {
  return readUsage(options, {
    from: new Date(Date.now() - 60_000).toISOString(),
    until: new Date(Date.now() + 60_000).toISOString(),
    offset: 0,
  }).evidence.filter(({ source }) => source === 'title');
}
async function eventually(predicate: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await Bun.sleep(5);
  }
  expect(predicate()).toBe(true);
}

function voicePeer(adapter: string) {
  if (adapter === 'gemini-live') {
    const peer = geminiPeer();
    const input = (text: string) => peer.emit({ serverContent: { inputTranscription: { text } } });
    const answer = (text: string) =>
      peer.emit({ serverContent: { outputTranscription: { text }, turnComplete: true } });
    return { factory: peer.factory, input, answer, disconnect: undefined };
  }
  const peer = provider();
  const input = (delta: string) => peer.receive({ type: 'session.input_transcript.delta', delta });
  const answer = (delta: string) =>
    peer.receive({ type: 'session.output_transcript.delta', delta });
  return { factory: peer.factory, input, answer, disconnect: peer.disconnect };
}

const callWorkspace = (live: string) =>
  workspace(`
[profile]
prompt="Fixture voice profile"
language="en"
conversation_title_model="text"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
transport="websocket"
${live}
${textRoute}`);

/** The quoted material of one title request. */
function quoted(request: { body: Record<string, unknown> } | undefined) {
  const messages = request!.body['messages'] as { content: string }[];
  const envelope = JSON.parse(messages.at(-1)!.content) as { external: { text: string } };
  return JSON.parse(envelope.external.text) as { language: string; call: string };
}

async function hangUp(voice: Awaited<ReturnType<typeof client>>) {
  voice.ws.send(JSON.stringify({ type: 'finish' }));
  await voice.closed;
}

function callFixture(result: Parameters<typeof titledPeer>[0], live = '', typed = textModel) {
  const options = callWorkspace(live);
  const peer = provider();
  const endpoint = titledPeer(result);
  const ports = {
    liveSockets: peer.factory,
    textModel: typed,
    textModelHttp: endpoint.http,
    secrets: secrets(),
  };
  const app = startTestRuntime(options, ports);
  const session = app.store.conversations.selected(options.cwd)!;
  const id = conversationId(session);
  return {
    app,
    options,
    ports,
    session,
    id,
    requests: endpoint.requests,
    say: (delta: string) => peer.receive({ type: 'session.input_transcript.delta', delta }),
    reply: (delta: string) => peer.receive({ type: 'session.output_transcript.delta', delta }),
    end: (reason: string) => peer.receive({ type: 'session.closed', reason }),
    title: (current: App = app) => current.store.conversations.get(options.cwd, id).title,
  };
}

test('a call is titled once after it ends, from its start to its latest topic', async () => {
  const f = callFixture((request) => (request === 1 ? 'Draft post' : 'Garden irrigation'));
  try {
    await send(f.app, f.id, 'Help me draft a post.');
    await eventually(() => f.title() === 'Draft post');
    const voice = await client(f.app.url, cleanup);
    f.say('Please draft post about our spring fair. ');
    f.reply('Here is a first draft.');
    for (let part = 1; part <= 40; part++) {
      f.say(`Now the irrigation of the school garden, step ${part}. `);
      f.reply(`Noted. ${'The pump and the hose need another look. '.repeat(5)}`);
    }
    await Bun.sleep(25);
    expect(f.requests).toHaveLength(1);
    await hangUp(voice);
    await eventually(() => f.title() === 'Garden irrigation');
    expect(f.requests).toHaveLength(2);
    const { language, call } = quoted(f.requests[1]);
    expect(language).toBe('en');
    expect(call).toStartWith('user: Please draft post about our spring fair.');
    expect(call).toContain('step 40');
    expect(Array.from(call).length).toBeLessThanOrEqual(1815);
  } finally {
    f.app.close();
  }
});

test('a short call is quoted whole with joined fragments and shortened answers', async () => {
  const f = callFixture('Paper order');
  try {
    const voice = await client(f.app.url, cleanup);
    for (const fragment of ['We need ', 'new paper ', 'for the flyers.']) f.say(fragment);
    f.reply('a'.repeat(200));
    await hangUp(voice);
    await eventually(() => f.title() === 'Paper order');
    expect(quoted(f.requests[0]).call).toBe(
      `user: We need new paper for the flyers.\nassistant: ${'a'.repeat(120)}`,
    );
  } finally {
    f.app.close();
  }
});

test('a call without user words sends no request', async () => {
  const f = callFixture('Unused');
  try {
    const voice = await client(f.app.url, cleanup);
    f.reply('Hello, how can I help?');
    await hangUp(voice);
    await Bun.sleep(25);
    expect(f.requests).toEqual([]);
  } finally {
    f.app.close();
  }
});

test('a reconnect keeps the call, which is titled at its real end', async () => {
  const f = callFixture('Library visit');
  try {
    const first = await client(f.app.url, cleanup);
    f.say('When does the library open?');
    f.reply('At nine.');
    first.ws.close();
    await first.closed;
    const resumed = await client(f.app.url, cleanup, {
      type: 'hello',
      version: 1,
      resumeToken: first.welcome!.resumeToken!,
    });
    f.say('And the reading room?');
    await Bun.sleep(25);
    expect(f.requests).toEqual([]);
    await hangUp(resumed);
    await eventually(() => f.title() === 'Library visit');
    expect(f.requests).toHaveLength(1);
    expect(quoted(f.requests[0]).call).toContain('When does the library open?');
    expect(quoted(f.requests[0]).call).toContain('And the reading room?');
  } finally {
    f.app.close();
  }
});

test('a shutdown does not end the call, which is titled after it resumes', async () => {
  const f = callFixture('Library visit');
  let app = f.app;
  try {
    const first = await client(app.url, cleanup);
    f.say('When does the library open?');
    app.close();
    await Bun.sleep(25);
    expect(f.requests).toEqual([]);
    app = startTestRuntime(f.options, f.ports);
    const resumed = await client(app.url, cleanup, {
      type: 'hello',
      version: 1,
      resumeToken: first.welcome!.resumeToken!,
    });
    f.say('And the reading room?');
    await hangUp(resumed);
    await eventually(() => f.title(app) === 'Library visit');
    expect(f.requests).toHaveLength(1);
    expect(quoted(f.requests[0]).call).toContain('When does the library open?');
  } finally {
    app.close();
  }
});

test('a call that the provider ends is titled', async () => {
  const f = callFixture('Library visit');
  try {
    const voice = await client(f.app.url, cleanup);
    f.say('When does the library open?');
    f.end('remote_hangup');
    await voice.closed;
    await eventually(() => f.title() === 'Library visit');
    expect(f.requests).toHaveLength(1);
  } finally {
    f.app.close();
  }
});

test.each(['empty', 'failed'])(
  'an %s answer keeps the previous title and the next call asks again',
  async (mode) => {
    const f = callFixture((request) => {
      if (request === 2) return 'Reading room';
      return mode === 'empty' ? '' : Promise.reject(new Error('Model connection lost'));
    });
    try {
      const voice = await client(f.app.url, cleanup);
      f.say('When does the library open?');
      await hangUp(voice);
      await eventually(() => f.requests.length === 1);
      await Bun.sleep(25);
      expect(f.title()).toBe('When does the library open?');
      const next = await client(f.app.url, cleanup);
      f.say('And the reading room?');
      await hangUp(next);
      await eventually(() => f.title() === 'Reading room');
      expect(f.requests).toHaveLength(2);
      expect(quoted(f.requests[1]).call).toBe('user: And the reading room?');
    } finally {
      f.app.close();
    }
  },
);

test('a chosen title wins over a pending answer and stops later requests', async () => {
  const title = Promise.withResolvers<string>();
  const f = callFixture(title.promise);
  try {
    const voice = await client(f.app.url, cleanup);
    f.say('When does the library open?');
    await hangUp(voice);
    await eventually(() => f.requests.length === 1);
    await rename(f.app, f.id, 'Errands');
    title.resolve('Library visit');
    await Bun.sleep(25);
    expect(f.title()).toBe('Errands');
    const next = await client(f.app.url, cleanup);
    f.say('And the reading room?');
    await hangUp(next);
    await Bun.sleep(25);
    expect(f.requests).toHaveLength(1);
    expect(f.title()).toBe('Errands');
  } finally {
    title.resolve('Library visit');
    f.app.close();
  }
});

test.each(['during the call', 'while the answer is pending'])(
  'a conversation deleted %s gets no title',
  async (moment) => {
    const title = Promise.withResolvers<string>();
    const f = callFixture(title.promise);
    try {
      const voice = await client(f.app.url, cleanup);
      f.say('When does the library open?');
      if (moment === 'while the answer is pending') {
        await hangUp(voice);
        await eventually(() => f.requests.length === 1);
      }
      expect((await request(f.app, '/' + f.id, 'DELETE')).status).toBe(200);
      title.resolve('Library visit');
      await Bun.sleep(25);
      expect((await request(f.app, '/' + f.id)).status).toBe(404);
      expect(f.requests).toHaveLength(moment === 'during the call' ? 0 : 1);
    } finally {
      title.resolve('Library visit');
      f.app.close();
    }
  },
);

test('a slow answer for an earlier call does not replace the title of a later one', async () => {
  const first = Promise.withResolvers<string>();
  const f = callFixture((request) => (request === 1 ? first.promise : 'Reading room'));
  try {
    const voice = await client(f.app.url, cleanup);
    f.say('When does the library open?');
    await hangUp(voice);
    const next = await client(f.app.url, cleanup);
    f.say('And the reading room?');
    await hangUp(next);
    await eventually(() => f.title() === 'Reading room');
    first.resolve('Library visit');
    await Bun.sleep(25);
    expect(f.title()).toBe('Reading room');
    expect(f.requests).toHaveLength(2);
  } finally {
    first.resolve('Library visit');
    f.app.close();
  }
});

test('a typed answer that ends while the call client is away waits for the call title', async () => {
  const answer = Promise.withResolvers<void>();
  const held = {
    turn: async () => {
      await answer.promise;
      return textModel.turn();
    },
  };
  const f = callFixture('Library visit', 'typedInput="text-model"', held);
  try {
    const first = await client(f.app.url, cleanup);
    f.say('When does the library open?');
    const response = await request(f.app, '/' + f.id + '/messages', 'POST', {
      text: 'Also check the reading room.',
    });
    const message = (await response.json()) as TypedMessage;
    first.ws.close();
    await first.closed;
    answer.resolve();
    await eventually(() => f.app.store.typed.get(message.id)?.state === 'completed');
    await Bun.sleep(25);
    expect(f.requests).toEqual([]);
    const resumed = await client(f.app.url, cleanup, {
      type: 'hello',
      version: 1,
      resumeToken: first.welcome!.resumeToken!,
    });
    await hangUp(resumed);
    await eventually(() => f.title() === 'Library visit');
    expect(f.requests).toHaveLength(1);
  } finally {
    answer.resolve();
    f.app.close();
  }
});

test('a typed answer that arrives after hangup sends no second title request', async () => {
  const answer = Promise.withResolvers<void>();
  const title = Promise.withResolvers<string>();
  const held = {
    turn: async () => {
      await answer.promise;
      return textModel.turn();
    },
  };
  const f = callFixture(title.promise, 'typedInput="text-model"', held);
  try {
    const voice = await client(f.app.url, cleanup);
    f.say('When does the library open?');
    const response = await request(f.app, '/' + f.id + '/messages', 'POST', {
      text: 'Also check the reading room.',
    });
    const message = (await response.json()) as TypedMessage;
    await hangUp(voice);
    await eventually(() => f.requests.length === 1);
    answer.resolve();
    await eventually(() => f.app.store.typed.get(message.id)?.state === 'completed');
    await Bun.sleep(25);
    expect(f.requests).toHaveLength(1);
    title.resolve('Library visit');
    await eventually(() => f.title() === 'Library visit');
  } finally {
    answer.resolve();
    title.resolve('Library visit');
    f.app.close();
  }
});

test.each(['text-model', 'live'])(
  'a typed message answered by the %s route during a call belongs to the call title',
  async (route) => {
    const f = callFixture('Library visit', route === 'live' ? '' : 'typedInput="text-model"');
    try {
      const voice = await client(f.app.url, cleanup);
      f.say('When does the library open?');
      const response = await request(f.app, '/' + f.id + '/messages', 'POST', {
        text: 'Also check the reading room.',
      });
      expect(response.status).toBe(200);
      const message = (await response.json()) as TypedMessage;
      const state = () => f.app.store.typed.get(message.id)?.state;
      await eventually(() => state() === (route === 'live' ? 'sent' : 'completed'));
      await Bun.sleep(25);
      expect(f.requests).toEqual([]);
      await hangUp(voice);
      await eventually(() => f.title() === 'Library visit');
      expect(f.requests).toHaveLength(1);
      expect(quoted(f.requests[0]).call).toContain('user: Also check the reading room.');
    } finally {
      f.app.close();
    }
  },
);

test.each([
  { adapter: 'gpt-live', language: 'de', proposed: 'Umschlagfarbe der Druckerei', manual: true },
  { adapter: 'gemini-live', language: 'fr', proposed: 'Couleur de la couverture', manual: false },
])(
  '$adapter quotes the call, tracks direct use and keeps the chosen title',
  async ({ adapter, language, proposed, manual }) => {
    const options = workspace(`
[profile]
prompt="Fixture voice profile"
language="${language}"
conversation_title_model="text"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
transport="websocket"
${adapter === 'gpt-live' ? 'model="gpt-live-1.1"\nvoice="nuri"\nresponsesModel="gpt-6-luna"' : 'model="gemini-4-live"'}
${textRoute}`);
    const peer = voicePeer(adapter);
    const title = Promise.withResolvers<string>();
    // The first call is a greeting. The model confirms that it names no topic.
    const endpoint = titledPeer((request) => (request === 1 ? '' : title.promise));
    const ports = { liveSockets: peer.factory, textModelHttp: endpoint.http, secrets: secrets() };
    let app = startTestRuntime(options, ports);
    try {
      const a = app.store.conversations.selected(options.cwd)!;
      const id = conversationId(a);
      const first = await client(app.url, cleanup);
      peer.input(greeting);
      peer.answer('Ja, ich höre dich.');
      await hangUp(first);
      await eventually(() => endpoint.requests.length === 1);
      const voice = await client(app.url, cleanup);
      const question =
        'Die Druckerei sucht neues Papier. Kannst du mir dazu bitte ein paar Vorschläge machen?';
      for (const fragment of question.match(/\S+\s*/gu)!) peer.input(fragment);
      peer.answer('Kornblumenblau passt.');
      expect(endpoint.requests).toHaveLength(1);
      await hangUp(voice);
      await eventually(() => endpoint.requests.length === 2);
      expect(endpoint.requests[1]).toMatchObject({
        path: '/v1/chat/completions',
        body: { model: 'fixture-title', max_tokens: 64 },
      });
      expect(quoted(endpoint.requests[1])).toEqual({
        language,
        call: `user: ${question}\nassistant: Kornblumenblau passt.`,
      });
      expect(endpoint.requests[1]!.body['tools']).toBeUndefined();
      if (manual) await rename(app, id, 'Druckerei');
      title.resolve(proposed);
      await eventually(
        () =>
          titleUsage(options).length === 2 &&
          titleUsage(options).every(({ usd }) => usd !== undefined),
      );
      const expected = manual ? 'Druckerei' : proposed;
      await eventually(() => app.store.conversations.get(options.cwd, id).title === expected);
      const usage = titleUsage(options);
      // Each call is one measured request.
      expect(usage).toHaveLength(2);
      for (const row of usage) {
        expect(row).toMatchObject({
          sessionId: a,
          payer: 'operator',
          requests: 1,
          inputTokens: 40,
          outputTokens: 5,
          estimated: true,
        });
        expect(row.usd).toBeCloseTo(0.00005, 10);
      }
      const report = await request(app, '/' + id + '/usage');
      expect(report.status).toBe(200);
      const measured = (await report.json()) as ConversationUsage;
      const titleCost = measured.costs.totals.find(({ source }) => source === 'title');
      expect(titleCost).toMatchObject({
        source: 'title',
        executionRoute: 'direct_model_api',
        payer: 'operator',
        requests: 2,
        inputTokens: 80,
        outputTokens: 10,
        reportedUsd: 0,
      });
      expect(titleCost?.estimatedUsd).toBeCloseTo(0.0001, 10);
      app.close();
      app = startTestRuntime(options, ports);
      const b = await create(app);
      const untouched = await view(app, b.id);
      const unrelatedUsage = (await (
        await request(app, '/' + b.id + '/usage')
      ).json()) as ConversationUsage;
      expect(unrelatedUsage.costs.totals.some(({ source }) => source === 'title')).toBe(false);
      expect(untouched.conversation.title).toBe('New conversation');
      expect((await view(app, id)).conversation.title).toBe(expected);
      expect(titleUsage(options)).toEqual(usage);
      const credential = (await credentialUses(app)).find(
        ({ reference }) => reference === 'dispatcher.api_key',
      );
      expect(credential?.use).toContain('conversation titles');
      expect(endpoint.requests).toHaveLength(2);
    } finally {
      title.resolve(proposed);
      app.close();
    }
  },
);

async function send(app: App, id: string, text: string) {
  const response = await request(app, '/' + id + '/messages', 'POST', { text });
  expect(response.status).toBe(200);
  const message = (await response.json()) as TypedMessage;
  await eventually(() => app.store.typed.get(message.id)?.state === 'completed');
}
const textModel = {
  turn: () =>
    Promise.resolve({ text: 'Das Papier ist bestellt.', finish: 'stop' as const, toolCalls: [] }),
};

test.each(['off', 'text', 'unpriced', 'uncertain', 'unmeasured'])(
  'the typed exchange respects opt-in, pricing and durable one-shot dispatch (%s)',
  async (mode) => {
    const options = workspace(`
[profile]
language="de"
${mode === 'off' ? '' : 'conversation_title_model="text"'}
${mode === 'unpriced' ? textRoute.replace('output_cost_per_token=0.000002', '') : textRoute}
`);
    // A confirmed empty answer to the greeting leaves the attempt open for the real topic.
    const endpoint = titledPeer(
      (request) => (request === 1 ? '' : 'Papierbestellung'),
      mode !== 'unmeasured',
    );
    const requests: string[] = [];
    const http: ModelHttp = (url, init) => {
      requests.push(modelUrl(url).href);
      if (mode === 'uncertain') return Promise.reject(new Error('Model connection lost'));
      return endpoint.http(url, init);
    };
    const ports = { textModel, textModelHttp: http, secrets: secrets() };
    let app = startTestRuntime(options, ports);
    try {
      const session = app.store.conversations.selected(options.cwd)!;
      const id = conversationId(session);
      const titled = mode === 'text' || mode === 'unmeasured';
      await send(app, id, greeting);
      if (titled || mode === 'uncertain') await eventually(() => requests.length === 1);
      else expect(requests).toEqual([]);
      await send(app, id, 'Bestelle Papier für die Druckerei.');
      if (titled) await eventually(() => requests.length === 2);
      const expected = titled ? 'Papierbestellung' : greeting;
      await eventually(() => app.store.conversations.get(options.cwd, id).title === expected);
      app.close();
      app = startTestRuntime(options, ports);
      await send(app, id, 'Bestelle auch die Umschläge.');
      expect(requests).toHaveLength(titled ? 2 : mode === 'uncertain' ? 1 : 0);
      expect((await view(app, id)).conversation.title).toBe(expected);
      if (mode === 'uncertain')
        expect(titleUsage(options)).toMatchObject([
          { requests: 1, gap: 'model_usage_unconfirmed' },
        ]);
    } finally {
      app.close();
    }
  },
);

test('an answer that ends while a greeting attempt is open names the topic after an empty result', async () => {
  const options = workspace(`
[profile]
language="de"
conversation_title_model="text"
${textRoute}
`);
  const first = Promise.withResolvers<string>();
  const endpoint = titledPeer((request) => (request === 1 ? first.promise : 'Papierbestellung'));
  const app = startTestRuntime(options, {
    textModel,
    textModelHttp: endpoint.http,
    secrets: secrets(),
  });
  try {
    const id = conversationId(app.store.conversations.selected(options.cwd)!);
    await send(app, id, greeting);
    await eventually(() => endpoint.requests.length === 1);
    await send(app, id, 'Bestelle Papier für die Druckerei.');
    expect(endpoint.requests).toHaveLength(1);
    first.resolve('');
    await eventually(
      () => app.store.conversations.get(options.cwd, id).title === 'Papierbestellung',
    );
    expect(endpoint.requests).toHaveLength(2);
  } finally {
    first.resolve('');
    app.close();
  }
});

test.each([0, 0.01])('summary connection observes its hourly limit (%s USD)', async (limit) => {
  const options = workspace(`
[profile]
language="de"
conversation_title_model="summary"
[profile.summary]
adapter="responses"
model="fixture-summary"
api_key="env:OVH_FIXTURE_KEY"
contextWindowTokens=4096
maxOutputTokens=48
networkIdleMs=3000
maxUsdPerHour=${limit}
inputUsdPerMillion=0.1
outputUsdPerMillion=0.5
`);
  let calls = 0;
  const http: ModelHttp = (url, init) => {
    calls++;
    expect(modelUrl(url).href).toBe('https://api.openai.com/v1/responses');
    expect(modelBody(init)).toMatchObject({
      model: 'fixture-summary',
      max_output_tokens: 48,
      store: false,
    });
    return Promise.resolve(
      Response.json({
        id: 'response_title',
        status: 'completed',
        model: 'fixture-summary',
        created_at: 1,
        output: [
          {
            type: 'message',
            id: 'message_title',
            role: 'assistant',
            content: [
              { type: 'output_text', text: 'Papierwahl für die Druckerei', annotations: [] },
            ],
          },
        ],
        usage: { input_tokens: 40, output_tokens: 5, total_tokens: 45 },
      }),
    );
  };
  const app = startTestRuntime(options, { textModel, textModelHttp: http, secrets: secrets() });
  try {
    const session = app.store.conversations.selected(options.cwd)!;
    const id = conversationId(session);
    await send(app, id, 'Welches Papier passt zur Druckerei?');
    if (limit) {
      await eventually(() => app.store.conversations.get(options.cwd, id).titleSource === 'model');
      expect(calls).toBe(1);
      expect(titleUsage(options)[0]?.usd).toBeCloseTo(0.0000065, 12);
      const credential = (await credentialUses(app)).find(
        ({ reference }) => reference === 'summary.api_key',
      );
      expect(credential?.use).toContain('conversation titles');
      expect(calls).toBe(1);
    } else {
      expect(calls).toBe(0);
      expect(titleUsage(options)).toEqual([]);
      expect((await view(app, id)).conversation.title).toBe('Welches Papier passt zur Druckerei?');
    }
  } finally {
    app.close();
  }
});

test.each(['off', 'text', 'summary', 'unpriced text'] as const)(
  'key settings show only the explicitly selected title route (%s)',
  async (mode) => {
    const titleMode = mode === 'unpriced text' ? 'text' : mode;
    const dispatch =
      mode === 'unpriced text'
        ? textRoute.replace('output_cost_per_token=0.000002', '')
        : textRoute;
    const options = workspace(`
[profile]
conversation_title_model="${titleMode}"
[profile.summary]
adapter="responses"
api_key="env:OVH_FIXTURE_KEY"
${dispatch}`);
    const endpoint = titledPeer('Unused title');
    const app = startTestRuntime(options, { textModelHttp: endpoint.http, secrets: secrets() });
    try {
      const uses = await credentialUses(app);
      const text = uses.find(({ reference }) => reference === 'dispatcher.api_key');
      const summary = uses.find(({ reference }) => reference === 'summary.api_key');
      expect(text?.use.includes('conversation titles')).toBe(mode === 'text');
      expect(summary?.use.includes('conversation titles')).toBe(mode === 'summary');
      expect(text?.shared).toEqual(['summary.api_key']);
      expect(summary?.shared).toEqual(['dispatcher.api_key']);
      expect(endpoint.requests).toHaveLength(0);
    } finally {
      app.close();
    }
  },
);

test('calendar warnings include parallel voice and late title work while direct audio continues', async () => {
  const options = workspace(`
[profile]
conversation_title_model="text"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
transport="websocket"
${textRoute.replace('0.000001', '0.001').replace('0.000002', '0.002')}`);
  let now = '2026-04-30T21:59:50.000Z';
  const end = '2026-04-30T22:00:00.000Z';
  const wall = spyOn(clock, 'now').mockImplementation(() => now);
  const generations: LiveSocketEvents[] = [];
  const peer = provider((frame, connection) => {
    if (frame['type'] === 'session.start') generations.push(connection);
  });
  const title = Promise.withResolvers<string>();
  const endpoint = titledPeer(title.promise);
  const ports = { liveSockets: peer.factory, textModelHttp: endpoint.http, secrets: secrets() };
  let app = startTestRuntime(options, ports);
  const costUrl = () => new URL('/v1/settings/cost-warnings', app.url);
  const snapshot = async () => {
    const response = await fetch(costUrl());
    expect(response.status).toBe(200);
    return (await response.json()) as CostWarnings;
  };
  const frameCount = (type: string) =>
    peer.requests.filter((frame) => frame['type'] === type).length;
  const audio = (device: Awaited<ReturnType<typeof client>>, position: number) => {
    const { clientGen, providerGen, playbackEpoch } = device.welcome as AudioWelcome;
    device.ws.send(
      encodeAudio({
        header: {
          version: 1,
          clientGen,
          providerGen,
          playbackEpoch,
          segment: 0,
          position,
          samples: 2,
          sampleRate: 24000,
        },
        samples: new Int16Array([200, -200]),
      }),
    );
  };
  const usage = (seconds: number, event_id: string, type = 'session.usage.updated') => ({
    type,
    event_id,
    usage: { seconds },
  });
  const april = {
    from: '2026-03-31T22:00:00.000Z',
    until: end,
    offset: 0,
  };
  try {
    const saved = await fetch(costUrl(), {
      method: 'PUT',
      headers: { Origin: costUrl().origin },
      body: JSON.stringify({ timeZone: 'Europe/Berlin', dailyUsd: 0.1, monthlyUsd: 0.15 }),
    });
    expect(saved.status).toBe(200);
    const a = app.store.conversations.selected(options.cwd)!;
    const first = await client(app.url, cleanup);
    audio(first, 0);
    await eventually(() => frameCount('session.input_audio.append') === 1);
    peer.receive({
      type: 'session.input_transcript.delta',
      delta: 'Welche Papiersorte eignet sich für den Umschlag unserer Vereinsbroschüre?',
    });
    peer.receive({
      type: 'session.output_transcript.delta',
      delta: 'Ich würde ungestrichenen Karton wählen.',
    });
    peer.receive(usage(120, 'april-observed'));
    const outbound = peer.requests.length;
    expect((await snapshot()).periods).toMatchObject([
      { period: 'day', estimatedUsd: 0.1, reached: true, missing: {} },
      { period: 'month', estimatedUsd: 0.1, reached: false },
    ]);
    expect((await snapshot()).periods[0]?.reached).toBe(true);
    expect(peer.requests).toHaveLength(outbound);
    expect(endpoint.requests).toHaveLength(0);
    expect(first.ws.readyState).toBe(WebSocket.OPEN);

    first.ws.close();
    await first.closed;
    const resumed = await client(app.url, cleanup, {
      type: 'hello',
      version: 1,
      resumeToken: first.welcome!.resumeToken!,
    });
    expect((resumed.welcome as AudioWelcome).resumed).toBe(true);
    audio(resumed, 2);
    await eventually(() => frameCount('session.input_audio.append') === 2);
    expect(frameCount('session.start')).toBe(1);
    now = '2026-04-30T21:59:59.999Z';
    resumed.ws.send(JSON.stringify({ type: 'finish' }));
    await resumed.closed;
    await eventually(() => endpoint.requests.length === 1);
    expect((await snapshot()).periods[0]).toMatchObject({
      missing: { model_usage_unconfirmed: 1 },
    });

    now = end;
    const next = await create(app);
    expect((await request(app, '/' + conversationId(a), 'DELETE')).status).toBe(200);
    const second = await client(app.url, cleanup);
    audio(second, 0);
    await eventually(() => frameCount('session.input_audio.append') === 3);
    expect(frameCount('session.start')).toBe(2);
    now = '2026-04-30T22:00:01.000Z';
    const final = JSON.stringify(usage(180, 'april-final', 'session.closed'));
    generations[0]!.message(final);
    generations[0]!.message(final);
    title.resolve('Karton für den Umschlag');
    await eventually(() =>
      readUsage(options, april).evidence.some(
        ({ source, usd }) => source === 'title' && usd !== undefined,
      ),
    );
    peer.receive(usage(60, 'may-observed'));
    expect((await snapshot()).periods).toMatchObject([
      { period: 'day', from: end, estimatedUsd: 0.05, reached: false },
      { period: 'month', from: end, estimatedUsd: 0.05, reached: false },
    ]);
    expect(readUsage(options, april).knownUsd).toBeCloseTo(0.2);
    expect(readUsage(options, april).evidence.filter(({ usd }) => usd !== undefined)).toHaveLength(
      3,
    );
    expect(endpoint.requests).toHaveLength(1);
    expect((await view(app, next.id)).conversation.title).toBe('New conversation');
    second.ws.send(JSON.stringify({ type: 'finish' }));
    await second.closed;
    peer.receive(usage(60, 'may-final', 'session.closed'));
    app.close();
    app = startTestRuntime(options, ports);
    expect((await snapshot()).periods).toMatchObject([
      { period: 'day', from: end, estimatedUsd: 0.05, reached: false, missing: {} },
      { period: 'month', from: end, estimatedUsd: 0.05, reached: false, missing: {} },
    ]);
    expect(readUsage(options, april).evidence.filter(({ usd }) => usd !== undefined)).toHaveLength(
      3,
    );
    expect(endpoint.requests).toHaveLength(1);
    expect((await request(app, '/' + conversationId(a))).status).toBe(404);
  } finally {
    title.resolve('Karton für den Umschlag');
    app.close();
    wall.mockRestore();
  }
});
