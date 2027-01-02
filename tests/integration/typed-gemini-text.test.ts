import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type {
  ConversationAttachment,
  ConversationTextModelSettings,
  ConversationUsage,
  LiveSettings,
  LiveSocketFactory,
  ModelHttp,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer } from './live-tool-helper';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

type Recorded = { url: string; headers: Headers; body: Record<string, unknown> };
type Part = Record<string, unknown>;

/** Speaks both providers' wire formats and records where every request went. */
function providers() {
  const requests: Recorded[] = [];
  const script: Part[][] = [];
  const usageMetadata = {
    promptTokenCount: 10_000,
    cachedContentTokenCount: 4000,
    candidatesTokenCount: 500,
    thoughtsTokenCount: 300,
    totalTokenCount: 10_800,
  };
  const http: ModelHttp = (url, init) => {
    const href = url instanceof Request ? url.url : url.toString();
    const body = JSON.parse(init!.body as string) as Recorded['body'];
    requests.push({ url: href, headers: new Headers(init!.headers), body });
    if (!href.includes('generativelanguage'))
      return Promise.resolve(openAiAnswer(body['model'] as string));
    const parts = script.shift() ?? [{ text: 'A red house.' }];
    return Promise.resolve(
      sse([
        {
          candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
          usageMetadata,
        },
      ]),
    );
  };
  return { http, requests, script };
}

function sse(events: unknown[]) {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function openAiAnswer(model: string) {
  const item = {
    type: 'message',
    id: 'msg_1',
    role: 'assistant',
    content: [{ type: 'output_text', text: 'OpenAI answer', annotations: [] }],
  };
  const response = {
    id: 'resp_1',
    created_at: 1,
    model,
    output: [{ ...item, status: 'completed' }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  };
  return sse([
    { type: 'response.created', response: { ...response, output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      delta: 'OpenAI answer',
    },
    { type: 'response.output_item.done', output_index: 0, item: response.output[0] },
    { type: 'response.completed', response },
  ]);
}

function setup(adapter: 'gemini-live' | 'gpt-live', liveSockets?: LiveSocketFactory) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-gemini-text-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const configure = (selected: string) =>
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
prompt="Fixture"
conversation_titles=false
[profile.live]
adapter="${selected}"
[profile.live.adapters.gemini-live]
model="gemini-live-1"
[profile.live.adapters.gemini-live.secrets]
api_key="env:GEMINI_KEY"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="env:OPENAI_KEY"
`,
    );
  configure(adapter);
  const peer = providers();
  const ports = {
    textModelHttp: peer.http,
    ...(liveSockets ? { liveSockets } : {}),
    liveModelGet: (url: string) =>
      Promise.resolve(
        url.includes('generativelanguage')
          ? {
              models: ['gemini-helium', 'gemini-4-neon'].map((id) => ({
                name: `models/${id}`,
                supportedGenerationMethods: ['generateContent'],
              })),
            }
          : { data: [{ id: 'gpt-6-sol' }, { id: 'gpt-6-luna' }] },
      ),
    secrets: {
      registry: new Map([
        [
          'env',
          {
            get: (name: string) => Promise.resolve(`fixture-${name}`),
            set: () => {
              throw new Error('Unexpected credential write');
            },
          },
        ],
      ]),
    },
  };
  let runtime = start({ cwd, home, port: 0 }, ports);
  cleanup.push(() => {
    runtime.close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const session = runtime.store.events(0)[0]!.sessionId;
  const base = `/v1/conversations/${conversationId(session)}`;
  const request = (path: string, method = 'GET', body?: unknown) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        // Settings changes need a browser origin.
        Origin: new URL(runtime.url).origin,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async <T>(path: string, method?: string, body?: unknown) =>
    (await (await request(path, method, body)).json()) as T;
  async function send(text: string, attachments?: string[]) {
    const message = await json<TypedMessage>(`${base}/messages`, 'POST', {
      text,
      ...(attachments ? { attachments } : {}),
    });
    const current = () => runtime.store.typed.get(message.id)!;
    while (['queued', 'running'].includes(current().state)) await Bun.sleep(5);
    return current();
  }
  return {
    ...peer,
    url: () => runtime.url,
    base,
    json,
    request,
    send,
    switchTo(selected: string) {
      runtime.close();
      configure(selected);
      runtime = start({ cwd, home, port: 0 }, ports);
    },
  };
}

test('a Gemini profile without a dispatcher answers text and images from Google only', async () => {
  const f = setup('gemini-live');
  const image = await f.json<ConversationAttachment>(`${f.base}/attachments`, 'POST', {
    name: 'picture.png',
    mediaType: 'image/png',
    data: 'YWJj',
  });
  expect(await f.send('What does this picture show?', [image.id])).toMatchObject({
    state: 'completed',
    response: 'A red house.',
  });
  expect(f.requests.map(({ url }) => url)).toEqual([
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:streamGenerateContent?alt=sse',
  ]);
  const { headers, body } = f.requests[0]!;
  expect(headers.get('x-goog-api-key')).toBe('fixture-GEMINI_KEY');
  expect(JSON.stringify(body['contents'])).toContain('{"mimeType":"image/png","data":"YWJj"}');
  // Unset settings stay with Google's defaults.
  expect(body['generationConfig']).toEqual({});
  const { costs } = await f.json<ConversationUsage>(`${f.base}/usage`);
  // 6000 input at 1.50, 4000 cached at 0.075 and 800 output with thinking at 7.50 per million.
  expect(costs.knownUsd).toBeCloseTo(0.0153, 10);
  expect(costs.totals[0]).toMatchObject({
    source: 'text',
    provider: 'google',
    model: 'gemini-helium',
  });
});

test('a tool round sends the thought signature and the result back to Gemini', async () => {
  const f = setup('gemini-live');
  f.script.push(
    [{ functionCall: { name: 'agent_list', args: {} }, thoughtSignature: 'signed-thought' }],
    [{ text: 'No agent is running.' }],
  );
  expect(await f.send('Which agents are there?')).toMatchObject({
    state: 'completed',
    response: 'No agent is running.',
  });
  const declared = JSON.stringify(f.requests[0]!.body['tools']);
  expect(declared).toContain('"name":"agent_list"');
  expect(declared).toContain('parametersJsonSchema');
  const second = JSON.stringify(f.requests[1]!.body['contents']);
  expect(second).toContain('"thoughtSignature":"signed-thought"');
  expect(second).toContain('"functionResponse"');
});

test('the text choice follows the provider and the other choice rests until you switch back', async () => {
  const f = setup('gpt-live');
  const path = `${f.base}/text-model`;
  expect(
    (await f.request(path, 'PUT', { model: 'gpt-6-sol', reasoningEffort: 'none' })).status,
  ).toBe(200);
  await f.send('First');

  f.switchTo('gemini-live');
  const { nativeMediaTypes, ...switched } = await f.json<ConversationTextModelSettings>(path);
  expect(nativeMediaTypes).toContain('image/heic');
  expect(switched).toEqual({
    model: 'gemini-helium',
    defaultModel: 'gemini-helium',
    selectable: true,
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    effort: 'high',
    defaultEffort: 'high',
  });
  expect((await f.send('Second')).state).toBe('completed');
  expect((await f.request(path, 'PUT', { model: 'gpt-6-sol' })).status).toBe(400);
  expect((await f.request(path, 'PUT', { reasoningEffort: 'max' })).status).toBe(400);

  f.switchTo('gpt-live');
  expect(await f.json<ConversationTextModelSettings>(path)).toMatchObject({
    override: 'gpt-6-sol',
    reasoningEffort: 'none',
  });
  await f.send('Third');
  expect(f.requests.map(({ url }) => new URL(url).hostname)).toEqual([
    'api.openai.com',
    'generativelanguage.googleapis.com',
    'api.openai.com',
  ]);
  expect(f.requests[2]!.body['model']).toBe('gpt-6-sol');
});

test('during a call, a switched provider offers no list for the text route that stays', async () => {
  const voice = geminiPeer();
  const f = setup('gemini-live', voice.factory);
  await client(f.url(), cleanup);
  const settings = await f.json<LiveSettings>('/v1/settings/live?catalog=false', 'PUT', {
    adapter: 'gpt-live',
  });
  expect(settings.selected).toBe('gpt-live');
  expect(settings.typedInput).toEqual({ direct: true, model: 'gemini-helium' });
});

test('Gemini offers the listed text models and applies the chosen model and effort', async () => {
  const f = setup('gemini-live');
  const settings = await f.json<LiveSettings>('/v1/settings/live?catalog=true');
  expect(settings.modelRoles?.typed).toEqual({
    source: 'live-adapter',
    model: 'gemini-helium',
    choices: [
      {
        model: 'gemini-helium',
        label: 'Gemini Helium',
        efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
      {
        model: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
    ],
  });
  expect(settings.typedInput).toMatchObject({ model: 'gemini-helium', selectable: true });
  const path = `${f.base}/text-model`;
  expect(
    (await f.request(path, 'PUT', { model: 'gemini-4-neon', reasoningEffort: 'low' })).status,
  ).toBe(200);
  await f.send('Think briefly');
  expect(f.requests[0]!.url).toContain('/models/gemini-4-neon:streamGenerateContent');
  expect(f.requests[0]!.body['generationConfig']).toEqual({
    thinkingConfig: { thinkingLevel: 'low' },
  });
});
