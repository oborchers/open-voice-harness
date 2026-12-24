import { afterEach, expect, test } from 'bun:test';
import type {
  CostWarningPreferences,
  CostWarnings,
  LiveSettings,
  LiveSettingsInput,
  TypedMessage,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { waitAgentTask } from './agent-wait';
import { modelPeer } from './model-peer';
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
transport = "websocket"
responsesModel = "gpt-6-luna"
typedInput = "text-model"
[profile.live.adapters.gpt-live.options.responses.reasoning]
effort = "medium"
`;
const gemini = `
[profile.live]
adapter = "gemini-live"
[profile.live.adapters.gemini-live]
transport = "websocket"
model = "gemini-4-live"
`;
const dispatcher = `
[profile.dispatcher]
adapter = "openai"
model = "gpt-6.1-terra"
api_key = "env:OPENAI_API_KEY"
reasoning_effort = "low"
context_window_tokens = 4096
input_cost_per_token = 0.000001
output_cost_per_token = 0.000002
`;
const summary = `
[profile.summary]
adapter = "responses"
model = "fixture-memory"
api_key = "env:OPENAI_API_KEY"
contextWindowTokens = 4096
maxOutputTokens = 48
inputUsdPerMillion = 0.1
outputUsdPerMillion = 0.5
reasoningEffort = "low"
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

function fakeSummary() {
  const requests: Record<string, unknown>[] = [];
  const port: NonNullable<Ports['summaryTransport']> = {
    send(body) {
      const request = JSON.parse(body) as Record<string, unknown>;
      requests.push(request);
      return Promise.resolve({
        status: 'completed',
        model: request['model'],
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: '{"conversation":"Local fixture summary","important":""}',
              },
            ],
          },
        ],
        usage: { input_tokens: 40, output_tokens: 10 },
      });
    },
  };
  return { requests, port };
}

test('separate text effort affects the next Responses request during an unchanged GPT-Live call', async () => {
  const voice = provider();
  const text = responsesPeer();
  const memory = fakeSummary();
  const finishJob = Promise.withResolvers<void>();
  const agent = modelPeer('openai-compatible', 'stop', undefined, () => finishJob.promise);
  cleanup.push(() => {
    finishJob.resolve();
    agent.close();
    text.close();
  });
  const worker = `
[profile.agents.worker]
backend = "builtin"
[profile.agents.worker.model]
adapter = "openai-compatible"
model = "fixture-agent"
base_url = "${agent.url}"
stream = false
`;
  const f = fixture(
    `conversation_title_model = "summary"\n${gpt}${dispatcher}${summary}${worker}`,
    {
      liveSockets: voice.factory,
      summaryTransport: memory.port,
      textModelHttp: (_url, init) => fetch(`${text.url}/responses`, init),
    },
  );
  const call = await client(f.app.url, cleanup);
  const initial = await f.read();
  expect(initial).toMatchObject({
    typedInput: { model: 'gpt-6.1-terra', direct: false },
    callReasoning: { model: 'gpt-6-luna' },
    callSummaryModel: 'fixture-memory',
    modelRoles: {
      dispatcher: {
        model: 'gpt-6.1-terra',
        reasoningEffort: 'low',
        inheritedEffort: 'low',
        modelOrigin: 'global',
        effortOrigin: 'global',
      },
      summary: { model: 'fixture-memory', reasoningEffort: 'low' },
      titles: { selected: 'summary', origin: 'global', available: ['text', 'summary'] },
    },
  });
  const gptSettings = initial.adapters.find(({ descriptor }) => descriptor.id === 'gpt-live')!;
  expect(gptSettings.defaultOrigins?.['responsesEffort']).toBe('global');

  const submitted = await f.app.tools.invoke('agent_submit', {
    agent: 'worker',
    prompt: 'Hold this independent task',
    idempotency_key: 'model-roles-agent',
  });
  const result = JSON.parse(submitted.text) as { result: { taskId: string } };
  const task = parseId('task', result.result.taskId);
  await agent.ready;
  await waitAgentTask(f.app.store, task, 'running');

  const pending = await f.send('First part of the proof');
  await waitFor(() => text.requests[0]);
  expect(text.requests[0]?.body).toMatchObject({
    model: 'gpt-6.1-terra',
    reasoning: { effort: 'low' },
  });
  const updated = await f.read({ modelRoles: { dispatcher: { reasoningEffort: 'high' } } });
  expect(updated.modelRoles?.dispatcher).toMatchObject({
    reasoningEffort: 'high',
    effortOrigin: 'browser-settings',
    inheritedEffort: 'low',
  });
  expect(updated.modelRoles?.summary).toEqual(initial.modelRoles?.summary);
  expect(updated.callReasoning).toEqual(initial.callReasoning);
  expect(updated.callSummaryModel).toBe('fixture-memory');
  expect(f.app.store.typed.get(pending.id)?.state).toBe('running');
  expect(call.ws.readyState).toBe(WebSocket.OPEN);
  expect(
    voice.requests
      .filter((frame) => ['session.start', 'session.update'].includes(String(frame['type'])))
      .map((frame) => frame['type']),
  ).toEqual(['session.start']);
  expect(text.requests).toHaveLength(1);
  expect(f.catalogRequests).toBe(0);
  await waitAgentTask(f.app.store, task, 'running');
  finishJob.resolve();
  await waitAgentTask(f.app.store, task, 'completed');
  expect(agent.requests.map(({ body }) => body['model'])).toEqual(['fixture-agent']);

  text.release();
  await waitFor(() => f.app.store.typed.get(pending.id)?.state === 'completed');
  const next = await f.send('Check the next request');
  await waitFor(() => f.app.store.typed.get(next.id)?.state === 'completed');
  const typed = text.requests.filter(({ body }) => body['model'] === 'gpt-6.1-terra');
  expect(typed.map(({ body }) => body['reasoning'])).toEqual([
    { effort: 'low' },
    { effort: 'high' },
  ]);
  voice.receive({ type: 'session.input_transcript.delta', delta: 'Record a voice summary' });
  await waitFor(() => memory.requests[0]);
  expect(memory.requests[0]).toMatchObject({
    model: 'fixture-memory',
    reasoning: { effort: 'low' },
  });
});

test('Gemini Live works independently and title changes require model-specific evidence', async () => {
  const voice = geminiPeer();
  const text = responsesPeer();
  const memory = fakeSummary();
  cleanup.push(() => text.close());
  const f = fixture(`conversation_title_model = "text"\n${gemini}${dispatcher}${summary}`, {
    liveSockets: voice.factory,
    summaryTransport: memory.port,
    textModelHttp: (_url, init) => fetch(`${text.url}/responses`, init),
  });
  const first = await f.read();
  expect(first.modelRoles?.callControl).toEqual({ source: 'voice', model: 'gemini-4-live' });
  expect(first.modelRoles?.titles.available).toEqual(['text', 'summary']);
  expect((await f.settings({ modelRoles: { dispatcher: { model: 'gpt-6.2-sol' } } })).status).toBe(
    400,
  );
  expect((await f.settings({ modelRoles: { summary: { model: 'gpt-6.2-sol' } } })).status).toBe(
    400,
  );
  expect(
    (
      await f.settings({
        modelRoles: {
          dispatcher: { model: 'gpt-6.2-sol', reasoningEffort: 'none' },
          titles: 'off',
        },
      })
    ).status,
  ).toBe(400);
  expect((await f.read()).modelRoles).toEqual(first.modelRoles);

  const changed = await f.read({
    modelRoles: {
      dispatcher: { model: 'gpt-6.2-sol', reasoningEffort: 'provider-default' },
      summary: { model: 'gpt-6-luna', reasoningEffort: 'high' },
      titles: 'off',
    },
  });
  expect(changed.modelRoles).toMatchObject({
    dispatcher: { model: 'gpt-6.2-sol', inheritedModel: 'gpt-6.1-terra' },
    summary: { model: 'gpt-6-luna', inheritedModel: 'fixture-memory' },
    titles: { selected: 'off', available: ['summary'], overridden: true },
  });
  expect(changed.modelRoles?.dispatcher?.reasoningEffort).toBeUndefined();
  const effective = f.app.config.values.profile;
  expect(effective.dispatcher?.input_cost_per_token).toBeUndefined();
  expect(effective.dispatcher?.output_cost_per_token).toBeUndefined();
  expect(effective.dispatcher?.context_window_tokens).toBeUndefined();
  expect(effective.summary?.inputUsdPerMillion).toBeUndefined();
  expect(effective.summary?.outputUsdPerMillion).toBeUndefined();
  expect(effective.summary?.contextWindowTokens).toBeUndefined();
  expect((await f.settings({ modelRoles: { titles: 'text' } })).status).toBe(400);
  expect(text.requests).toHaveLength(0);
  expect(memory.requests).toHaveLength(0);
  expect(voice.frames).toHaveLength(0);

  f.restart();
  expect((await f.read()).modelRoles).toEqual(changed.modelRoles);
  text.release();
  const next = await f.send('Check the model defaults');
  await waitFor(() => f.app.store.typed.get(next.id)?.state === 'completed');
  expect(text.requests[0]?.body['model']).toBe('gpt-6.2-sol');
  expect(text.requests[0]?.body['reasoning']).toBeUndefined();
  await client(f.app.url, cleanup);
  expect(voice.frames[0]?.setup).toMatchObject({ model: 'models/gemini-4-live' });
  voice.emit({ serverContent: { inputTranscription: { text: 'Comparing printer prices' } } });
  voice.emit({
    serverContent: { outputTranscription: { text: 'Use the local estimate.' }, turnComplete: true },
  });
  await waitFor(() => memory.requests[0]);
  expect(memory.requests[0]).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'high' } });
  const localTitle = f.app.store.conversations.get(f.folder, conversationId(f.session));
  expect(localTitle.title).toBe('Check the model defaults');
  expect(localTitle.titleSource).toBeUndefined();
  expect(text.requests).toHaveLength(1);

  const reset = await f.read({ modelRoles: { dispatcher: null, summary: null, titles: null } });
  expect(reset.modelRoles).toEqual(first.modelRoles);
  expect(reset.callSummaryModel).toBe('gpt-6-luna');
  expect(f.catalogRequests).toBe(0);
  expect(text.requests).toHaveLength(1);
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
  const f = fixture(`conversation_title_model = "summary"\n${gpt}${dispatcher}${summary}${agent}`, {
    liveSockets: voice.factory,
    summaryTransport: fakeSummary().port,
  });
  const agents = () => f.app.config.values.profile.agents;
  const original = structuredClone(agents());
  expect(original?.['worker']?.model).toMatchObject({
    model: 'gpt-6.1-terra',
    reasoning_effort: 'medium',
    max_output_tokens: 128,
  });
  const changes: LiveSettingsInput[] = [
    { modelRoles: { dispatcher: { model: 'gpt-6.2-sol', reasoningEffort: 'high' } } },
    { modelRoles: { summary: { model: 'gpt-6-luna', reasoningEffort: 'high' } } },
    { modelRoles: { titles: 'off' } },
    { adapters: { 'gpt-live': { configVersion: 1, values: { responsesEffort: 'high' } } } },
    { modelRoles: { dispatcher: null, summary: null, titles: null } },
  ];
  for (const change of changes) {
    await f.read(change);
    expect(agents()).toEqual(original);
  }
  f.restart();
  expect(agents()).toEqual(original);
});

test('a configured client dispatcher is shared and Gemini starts without any additional model', async () => {
  const gptVoice = provider();
  const shared = fixture(
    `conversation_title_model = "text"\n${gpt.replace('typedInput = "text-model"', 'delegation = "client"')}${dispatcher}`,
    {
      liveSockets: gptVoice.factory,
    },
  );
  expect((await shared.read()).modelRoles).toMatchObject({
    typed: { source: 'dispatcher', model: 'gpt-6.1-terra' },
    callControl: { source: 'dispatcher', model: 'gpt-6.1-terra' },
    titles: { selected: 'text', available: ['text', 'summary'] },
  });
  const voice = geminiPeer();
  const alone = fixture(gemini, { liveSockets: voice.factory });
  expect((await alone.read()).modelRoles).toMatchObject({
    typed: { source: 'none' },
    summaries: 'off',
    titles: { selected: 'off', available: [] },
  });
  await client(alone.app.url, cleanup);
  expect(voice.frames[0]?.setup).toMatchObject({ model: 'models/gemini-4-live' });
});

test('calendar warnings follow live role changes and do not dispatch model work', async () => {
  const voice = provider();
  const text = responsesPeer();
  const memory = fakeSummary();
  cleanup.push(() => text.close());
  const f = fixture(
    `conversation_title_model = "off"\n${gpt}${dispatcher}${summary.replace('inputUsdPerMillion = 0.1', 'inputUsdPerMillion = 1')}`,
    {
      liveSockets: voice.factory,
      summaryTransport: memory.port,
      textModelHttp: (_url, init) => fetch(`${text.url}/responses`, init),
    },
  );
  const first = await client(f.app.url, cleanup);
  await f.costs({ timeZone: 'UTC', dailyUsd: 0.000008, monthlyUsd: 0.01 });
  text.release();
  const initial = await f.send('Check the original direct text price');
  await waitFor(() => f.app.store.typed.get(initial.id)?.state === 'completed');
  expect(f.usage().find(({ source }) => source === 'text')).toMatchObject({
    model: 'gpt-6.1-terra',
    payer: 'operator',
    executionRoute: 'direct_model_api',
    estimated: true,
    usd: 0.000008,
  });
  expect((await f.costs()).periods[0]?.reached).toBe(true);

  const changed = await f.read({
    modelRoles: {
      dispatcher: { model: 'gpt-6.2-sol' },
      summary: { model: 'gpt-6-luna' },
      titles: 'summary',
    },
  });
  expect(changed.modelRoles).toMatchObject({
    dispatcher: { model: 'gpt-6.2-sol', modelOrigin: 'browser-settings' },
    summary: { model: 'gpt-6-luna', modelOrigin: 'browser-settings' },
    titles: { selected: 'summary', origin: 'browser-settings' },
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
  await waitFor(() =>
    f
      .usage()
      .some(
        ({ source, model, usd }) =>
          source === 'summary' && model === 'fixture-memory' && usd !== undefined,
      ),
  );
  expect(f.usage().find(({ source }) => source === 'summary')).toMatchObject({
    model: 'fixture-memory',
    priceSource: 'Configured summary token rates',
    payer: 'operator',
  });
  expect(f.usage().find(({ source }) => source === 'summary')?.usd).toBeCloseTo(0.000045, 12);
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
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6-luna',
  ]);
  const title = f.usage().find(({ source }) => source === 'title');
  expect(title).toMatchObject({
    model: 'gpt-6-luna',
    payer: 'operator',
    executionRoute: 'direct_model_api',
    estimated: true,
  });
  expect(title?.usd).toBeCloseTo(0.0000017, 12);
  const second = await client(f.app.url, cleanup);
  voice.receive({ type: 'session.input_transcript.delta', delta: 'Remember the next proof' });
  await waitFor(() =>
    f
      .usage()
      .some(
        ({ source, model, usd }) =>
          source === 'summary' && model === 'gpt-6-luna' && usd !== undefined,
      ),
  );
  const updatedSummary = f
    .usage()
    .find(({ source, model }) => source === 'summary' && model === 'gpt-6-luna');
  expect(updatedSummary).toMatchObject({
    priceSource: 'Built-in GPT-6 Luna summary rates',
    payer: 'operator',
    estimated: true,
  });
  expect(updatedSummary?.usd).toBeCloseTo(0.000009, 12);
  const counts = [
    voice.requests.length,
    text.requests.length,
    memory.requests.length,
    f.catalogRequests,
  ];
  await f.costs();
  await f.costs();
  expect([
    voice.requests.length,
    text.requests.length,
    memory.requests.length,
    f.catalogRequests,
  ]).toEqual(counts);
  expect(second.ws.readyState).toBe(WebSocket.OPEN);
});

async function waitFor(value: () => unknown) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (value()) return;
    await Bun.sleep(10);
  }
  expect(value()).toBeTruthy();
}
