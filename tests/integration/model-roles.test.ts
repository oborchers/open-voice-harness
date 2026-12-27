import { afterEach, expect, spyOn, test } from 'bun:test';
import { realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import type {
  CostWarningPreferences,
  CostWarnings,
  LiveSettings,
  LiveSettingsInput,
  TypedMessage,
} from '@ovh/core/contracts';
import { conversationId } from '@ovh/core';
import { readUsage } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';
import { responsesPeer } from './responses-peer';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const gpt = `
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
responsesModel = "gpt-6-luna"
typedInput = "text-model"
[profile.live.adapters.gpt-live.options.responses.reasoning]
effort = "medium"
`;
const gemini = `
[profile.live]
adapter = "gemini-live"
[profile.live.adapters.gemini-live]
model = "gemini-live-1"
`;
const summary = `
[profile.summary]
debounceSeconds = 1
`;

type Ports = NonNullable<Parameters<typeof startTestRuntime>[1]>;
function fixture(profile: string, ports: Ports) {
  const options = workspace(`[profile]\nprompt = "Role settings fixture"\n${profile}`);
  let catalogRequests = 0;
  const start = () =>
    startTestRuntime(options, {
      ...ports,
      liveModelGet: () => {
        catalogRequests++;
        return Promise.resolve({ data: [] });
      },
    });
  let app = start();
  cleanup.push(() => app.close());
  function request(path: string, method: string, input?: object) {
    return fetch(new URL(path, app.url), {
      method,
      headers: {
        Origin: new URL(app.url).origin,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
  }
  const settings = (input?: LiveSettingsInput) =>
    request('/v1/settings/live?catalog=false', input ? 'PUT' : 'GET', input);
  const usageFrom = new Date(Date.now() - 1000).toISOString();
  return {
    get app() {
      return app;
    },
    folder: options.cwd,
    options,
    get catalogRequests() {
      return catalogRequests;
    },
    get session() {
      return app.store.conversations.selected(options.cwd)!;
    },
    settings,
    usage: () =>
      readUsage(options, {
        from: usageFrom,
        until: new Date(Date.now() + 1000).toISOString(),
        offset: 0,
      }).evidence,
    async costs(input?: CostWarningPreferences) {
      const response = await request('/v1/settings/cost-warnings', input ? 'PUT' : 'GET', input);
      expect(response.status).toBe(200);
      return (await response.json()) as CostWarnings;
    },
    async read(input?: LiveSettingsInput) {
      const result = await settings(input);
      expect(result.status).toBe(200);
      return (await result.json()) as LiveSettings;
    },
    async send(text: string) {
      const session = app.store.conversations.selected(options.cwd)!;
      const response = await request(
        `/v1/conversations/${conversationId(session)}/messages`,
        'POST',
        { text },
      );
      expect(response.status).toBe(200);
      return (await response.json()) as TypedMessage;
    },
    restart() {
      app.close();
      app = start();
    },
  };
}

const fixtureSummary = '{"conversation":"Local fixture summary","important":""}';

/** Answers as either provider and keeps every request. Typed OpenAI replies go to the peer. */
function providerModels(peer?: { url: string }) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const summaries: Record<string, unknown>[] = [];
  const http: NonNullable<Ports['textModelHttp']> = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const body = JSON.parse(init!.body as string) as Record<string, unknown>;
    requests.push({ url, body });
    const summary = /json_schema|responseJsonSchema/.test(init!.body as string);
    if (summary) summaries.push(body);
    const text = summary ? fixtureSummary : 'Fixture title';
    if (url.includes('googleapis.com')) return Promise.resolve(geminiReply(url, text));
    if (!summary && peer) return fetch(`${peer.url}/responses`, init);
    return Promise.resolve(openAiReply(text));
  };
  return { requests, summaries, http };
}

function openAiReply(text: string) {
  return Response.json({
    id: 'response_fixture',
    created_at: 1,
    model: 'gpt-6-luna',
    status: 'completed',
    output: [
      {
        type: 'message',
        id: 'message_fixture',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 40, output_tokens: 10 },
  });
}

function geminiReply(url: string, text: string) {
  const body = {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 50 },
  };
  if (!url.includes('streamGenerateContent')) return Response.json(body);
  return new Response(`data: ${JSON.stringify(body)}\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

test('a Gemini key alone types, titles and summarizes without any request to OpenAI', async () => {
  const voice = geminiPeer();
  const models = providerModels();
  const f = fixture(`${gemini}${summary}maxUsdPerHour = 1\n`, {
    liveSockets: voice.factory,
    textModelHttp: models.http,
  });
  expect((await f.read()).modelRoles).toMatchObject({
    typed: { source: 'live-adapter', model: 'gemini-helium' },
    summaries: 'model',
    titles: { enabled: true, available: true, model: 'Gemini Helium' },
  });
  const typed = await f.send('Find a paper stock for the newsletter');
  await waitFor(() => f.app.store.typed.get(typed.id)?.state === 'completed');
  const title = () => f.app.store.conversations.get(f.folder, conversationId(f.session)).title;
  await waitFor(() => title() === 'Fixture title');
  const titleRequest = models.requests.at(-1)!;
  expect(titleRequest.body).toMatchObject({
    generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: 'minimal' } },
    cacheControl: { mode: 'OFF' },
  });
  await client(f.app.url, cleanup);
  voice.input('Comparing printer prices');
  voice.answer('Use the local estimate.');
  await waitFor(() => models.summaries[0]);
  expect(models.summaries[0]).toMatchObject({
    generationConfig: { maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: 'low' } },
  });
  await waitFor(() => f.usage().some(({ source, usd }) => source === 'summary' && usd));
  expect(f.usage().find(({ source }) => source === 'title')).toMatchObject({
    provider: 'google',
    model: 'gemini-helium',
    payer: 'operator',
  });
  expect(models.requests.every(({ url }) => url.includes('googleapis.com'))).toBe(true);
  expect(f.catalogRequests).toBe(0);
});

test('the switches stop background requests and survive a restart', async () => {
  const voice = provider();
  const text = responsesPeer();
  const models = providerModels(text);
  cleanup.push(() => text.close());
  const f = fixture(`${gpt}${summary}`, {
    liveSockets: voice.factory,
    textModelHttp: models.http,
  });
  const off = await f.read({ modelRoles: { titles: false, summaries: false } });
  expect(off.modelRoles).toMatchObject({
    summaries: 'off',
    summaryEnablement: { enabled: false, inherited: true, overridden: true },
    titles: { enabled: false, inherited: true, overridden: true },
  });
  f.restart();
  expect((await f.read()).modelRoles).toEqual(off.modelRoles);
  text.release();
  const typed = await f.send('Check the model defaults');
  await waitFor(() => f.app.store.typed.get(typed.id)?.state === 'completed');
  expect(f.app.store.conversations.get(f.folder, conversationId(f.session)).title).toBe(
    'Check the model defaults',
  );
  expect(models.requests).toHaveLength(1);
  const on = await f.read({ modelRoles: { titles: null, summaries: null } });
  expect(on.modelRoles).toMatchObject({
    summaries: 'model',
    titles: { enabled: true, overridden: false },
  });
  const next = await f.send('Name this exchange');
  await waitFor(() => f.app.store.typed.get(next.id)?.state === 'completed');
  await waitFor(() => models.requests.length === 3);
  expect(models.requests.every(({ url }) => !url.includes('googleapis.com'))).toBe(true);
});

test('saved choices of removed settings are dropped and the other choices survive', async () => {
  const voice = provider();
  const f = fixture(gpt, { liveSockets: voice.factory, textModelHttp: providerModels().http });
  const path = settingsPath(f.options.home, f.folder, 'default');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `[live]
language="de-DE"
[live.modelRoles]
summaries=false
titles="off"
[live.modelRoles.dispatcher]
model="gpt-6.1-terra"
[live.modelRoles.summary]
model="gpt-6-luna"
credentialSource="voice"
`,
  );
  const warnings = spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warnings.mockRestore());
  f.restart();
  const settings = await f.read();
  expect(settings.language?.value).toBe('de-DE');
  expect(settings.modelRoles).toMatchObject({
    summaryEnablement: { enabled: false, overridden: true },
    titles: { enabled: false, overridden: true },
  });
  expect(warnings).toHaveBeenCalledWith(
    expect.stringContaining(`Rewrote lines of v0.14.0 in ${realpathSync(path)}.`),
  );
});

test('role overrides leave the configuration of a built-in agent on the same model intact', async () => {
  const voice = provider();
  const agent = `
[profile.agents.worker]
backend = "builtin"
[profile.agents.worker.model]
adapter = "openai"
model = "gpt-6.1-terra"
reasoning_effort = "medium"
max_output_tokens = 128
input_cost_per_token = 0.000003
output_cost_per_token = 0.000004
`;
  const f = fixture(`${gpt}${summary}${agent}`, {
    liveSockets: voice.factory,
    textModelHttp: providerModels().http,
  });
  const agents = () => f.app.config.values.profile.agents;
  const original = structuredClone(agents());
  expect(original?.['worker']?.model).toMatchObject({
    model: 'gpt-6.1-terra',
    reasoning_effort: 'medium',
    max_output_tokens: 128,
  });
  const changes: LiveSettingsInput[] = [
    { modelRoles: { summaries: false } },
    { modelRoles: { titles: false } },
    { adapters: { 'gpt-live': { configVersion: 1, values: { responsesEffort: 'high' } } } },
    { modelRoles: { summaries: null, titles: null } },
  ];
  for (const change of changes) {
    await f.read(change);
    expect(agents()).toEqual(original);
  }
  f.restart();
  expect(agents()).toEqual(original);
});

test('each provider types with its own model and starts without any additional one', async () => {
  const gptVoice = provider();
  const openai = fixture(gpt, { liveSockets: gptVoice.factory });
  expect((await openai.read()).modelRoles).toMatchObject({
    typed: { source: 'live-adapter', model: 'gpt-6-luna', sharedReasoning: true },
    callControl: { source: 'live-reasoning' },
    titles: { enabled: true, available: true, model: 'GPT-6 Luna' },
  });
  const voice = geminiPeer();
  const alone = fixture(gemini, { liveSockets: voice.factory });
  expect((await alone.read()).modelRoles).toMatchObject({
    typed: { source: 'live-adapter', model: 'gemini-helium' },
    summaries: 'model',
    titles: { enabled: true, available: true, model: 'Gemini Helium' },
  });
  await client(alone.app.url, cleanup);
  expect(voice.frames[0]?.setup).toMatchObject({ model: 'gemini-live-1' });
});

test('calendar warnings follow live role changes and do not dispatch model work', async () => {
  // It confirms a changed model like the provider, so saving settings waits for no timeout.
  const voice = provider((frame, events) => {
    if (frame['type'] === 'session.update')
      events.message(
        JSON.stringify({ type: 'session.updated', client_event_id: frame['event_id'] }),
      );
  });
  const text = responsesPeer();
  const models = providerModels(text);
  cleanup.push(() => text.close());
  const f = fixture(`conversation_titles = false\n${gpt}${summary}`, {
    liveSockets: voice.factory,
    textModelHttp: models.http,
  });
  const first = await client(f.app.url, cleanup);
  await f.costs({ timeZone: 'UTC', dailyUsd: 0.000001, monthlyUsd: 0.01 });
  text.release();
  const initial = await f.send('Check the original direct text price');
  await waitFor(() => f.app.store.typed.get(initial.id)?.state === 'completed');
  expect(f.usage().find(({ source }) => source === 'text')).toMatchObject({
    model: 'gpt-6-luna',
    payer: 'operator',
    executionRoute: 'direct_model_api',
    estimated: true,
  });
  expect((await f.costs()).periods[0]?.reached).toBe(true);

  const changed = await f.read({
    adapters: { 'gpt-live': { configVersion: 1, values: { responsesModel: 'gpt-6.2-sol' } } },
    modelRoles: { titles: true },
  });
  expect(changed.modelRoles).toMatchObject({
    typed: { model: 'gpt-6.2-sol' },
    titles: { enabled: true, origin: 'browser-settings' },
  });
  const next = await f.send('Find a paper stock for the newsletter');
  await waitFor(() => f.app.store.typed.get(next.id)?.state === 'completed');
  const current = f.usage();
  expect(
    current.find(({ source, model }) => source === 'text' && model === 'gpt-6.2-sol'),
  ).toMatchObject({
    payer: 'operator',
    inputTokens: 2,
    outputTokens: 3,
  });
  expect(
    current.find(({ source, model }) => source === 'text' && model === 'gpt-6.2-sol'),
  ).toMatchObject({ usd: 0.000034, estimated: true });
  voice.receive({ type: 'session.input_transcript.delta', delta: 'A new part of the briefing' });
  await waitFor(() => f.usage().some(({ source, usd }) => source === 'summary' && usd));
  expect(f.usage().find(({ source }) => source === 'summary')).toMatchObject({
    model: 'gpt-6-luna',
    payer: 'operator',
    estimated: true,
  });
  expect(f.usage().find(({ source }) => source === 'summary')?.usd).toBeCloseTo(0.000009, 12);
  expect((await f.costs()).periods[0]).toMatchObject({
    reached: true,
    missing: { connection_usage_pending: 1 },
  });
  expect(first.ws.readyState).toBe(WebSocket.OPEN);
  expect(voice.requests.filter((frame) => frame['type'] === 'session.start')).toHaveLength(1);

  first.ws.send(JSON.stringify({ type: 'finish' }));
  await first.closed;
  // The running call is named with the changed title role once it ends.
  await waitFor(() => f.usage().some(({ source, usd }) => source === 'title' && usd !== undefined));
  expect(text.requests.map(({ body }) => body['model'])).toEqual([
    'gpt-6-luna',
    'gpt-6.2-sol',
    'gpt-6-luna',
  ]);
  expect(text.requests[2]!.body['reasoning']).toEqual({ effort: 'none' });
  const title = f.usage().find(({ source }) => source === 'title');
  expect(title).toMatchObject({
    model: 'gpt-6-luna',
    payer: 'operator',
    executionRoute: 'direct_model_api',
    estimated: true,
  });
  expect(title?.usd).toBeCloseTo(0.0000017, 12);
  const second = await client(f.app.url, cleanup);
  const counts = () => [voice.requests.length, text.requests.length, f.catalogRequests];
  const before = counts();
  await f.costs();
  await f.costs();
  expect(counts()).toEqual(before);
  expect(second.ws.readyState).toBe(WebSocket.OPEN);
});

async function waitFor(value: () => unknown) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (value()) return;
    await Bun.sleep(10);
  }
  expect(value()).toBeTruthy();
}
