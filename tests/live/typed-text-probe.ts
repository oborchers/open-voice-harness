/**
 * Explicit paid probe for typed replies with the text model of either voice provider. It sends
 * nothing without --execute, never retries and reserves the worst-case price of each request
 * before sending it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { deflateSync } from 'node:zlib';
import { conversationId, externalEnvelope, profileText, Store, taskText } from '@ovh/core';
import { sdkModelProvider } from '@ovh/live';
import { start } from '@ovh/server';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, LiveTool, ModelHttp, ModelTurn, SessionId } from '@ovh/core/contracts';
import { modelPrice } from '../../packages/live/src/model-pricing';
import { openDatabase } from '../../packages/server/src/platform/database';
import { clock, digest, identity } from '../../packages/server/src/platform/runtime';
import { sendsToApp } from './typed-cancel-verdict';
import { recapQuestion, recapResults, seedRecap } from './typed-recap';
import { plainRecap, recapLanguages, type RecapLanguage } from './typed-recap-verdict';

const providers = {
  'gemini-live': { model: 'gemini-helium', key: 'GEMINI_API_KEY', config: { adapter: 'google' } },
  'gpt-live': {
    model: 'gpt-6-luna',
    key: 'OPENAI_API_KEY',
    config: { adapter: 'openai', api: 'responses' },
  },
} as const;

const { values } = parseArgs({
  options: {
    'max-usd': { type: 'string' },
    provider: { type: 'string', default: 'gemini-live' },
    model: { type: 'string' },
    report: { type: 'string' },
    only: { type: 'string', default: '' },
    runs: { type: 'string', default: '1' },
    execute: { type: 'boolean', default: false },
  },
});
const maxUsd = Number(values['max-usd']);
const live = values.provider as keyof typeof providers;
const selected = Object.hasOwn(providers, live) ? providers[live] : undefined;
const model = values.model ?? selected?.model ?? '';
const runs = Number(values.runs);
if (!selected || !(maxUsd > 0 && maxUsd <= 2) || !modelPrice(model, 0, 0) || !(runs >= 1))
  throw new Error(
    'Usage: typed-text-probe.ts --max-usd <0..2> [--provider gemini-live|gpt-live] [--model <text model>] [--only <case name part>] [--runs <n>] [--report <file>] [--execute]',
  );
const maxOutputTokens = 8192;
/** Confirmed costs, plus the full reservation of every request without a usage report. */
let spentUsd = 0;
let openUsd = 0;
let requests = 0;

/** Bytes of the request overestimate its input tokens, images included. */
const http: ModelHttp = (url, init) => {
  const bytes = new TextEncoder().encode(init!.body as string).length;
  const worst = modelPrice(model, bytes, maxOutputTokens)!.usd;
  if (spentUsd + worst > maxUsd) throw new Error(`Cost cap USD ${maxUsd} reached`);
  spentUsd += worst;
  openUsd = worst;
  requests++;
  return fetch(url, init);
};
const provider = sdkModelProvider({
  config: { ...selected.config, model },
  http,
  maxRetries: 0,
  key: () => Promise.resolve(process.env[selected.key]),
  usage: () => (usage) => {
    if (usage.usd === undefined) return;
    spentUsd += usage.usd - openUsd;
    openUsd = 0;
  },
});

const text = { type: 'string', minLength: 1 };
/** Shapes that Model Context Protocol servers commonly send, unchanged. */
const mcpTools: LiveTool[] = [
  {
    name: 'mcp__tracker__search',
    description: 'Search the issue tracker. Returns issue IDs and titles.',
    parameters: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        query: text,
        state: { anyOf: [{ enum: ['open', 'closed'] }, { type: 'null' }] },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        since: { type: ['string', 'null'], format: 'date-time' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'mcp__tracker__read',
    description: 'Read one issue by its ID. The body holds the current status.',
    parameters: {
      type: 'object',
      properties: {
        id: { $ref: '#/$defs/IssueId' },
        fields: { type: 'array', items: { enum: ['body', 'comments'] }, maxItems: 2 },
        options: { type: 'object', propertyNames: { pattern: '^[a-z]+$' } },
      },
      required: ['id'],
      $defs: { IssueId: { type: 'string', pattern: '^ISSUE-[0-9]+$' } },
    },
  },
];

/** A solid red 32x32 PNG. */
function redSquare() {
  const size = 32;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.from([0, 0, 0, size, 0, 0, 0, size, 8, 2, 0, 0, 0]);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from('ff0000'.repeat(size), 'hex')]);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

type Scenario = {
  name: string;
  task: string;
  tools: LiveTool[];
  image?: boolean;
  /** A recording that the text model gets by name and type only. */
  recording?: boolean;
  /** The product's own instructions for a typed message, instead of the short ones. */
  instructions?: ModelTurn['instructions'];
  /** The history, texts and time that the product sends with a typed message. */
  summary?: ModelTurn['summary'];
  /** Tools that the model must not call. */
  never?: string[];
  /** Fake tool results by tool name. No tool runs. */
  results?: Record<string, string>;
  expect: RegExp | ((reply: string) => boolean);
  calls?: string[];
  /** The task that every agent_cancel call must name. */
  cancelled?: string;
};

async function run(scenario: Scenario, store: Store, sessionId: ReturnType<Store['create']>['id']) {
  const envelope = (id: string, content: string) =>
    externalEnvelope(store, sessionId, {
      id,
      source: 'builtin:probe',
      kind: 'tool_result',
      time: clock.now(),
      text: content,
    });
  const exchanges: ModelTurn['exchanges'] = [];
  const calls: string[] = [];
  let wrongTask = false;
  const replies = (reply: string) =>
    typeof scenario.expect === 'function' ? scenario.expect(reply) : scenario.expect.test(reply);
  let signed = 0;
  /** A typed answer keeps the text of every tool round, as the product does. */
  let answer = '';
  for (let step = 0; step < 4; step++) {
    const response = await provider.turn(
      {
        instructions:
          scenario.instructions ??
          profileText('Answer briefly. Use a tool when the answer needs it.'),
        task: taskText(scenario.task),
        ...(scenario.summary && { summary: scenario.summary }),
        tools: scenario.tools,
        exchanges,
        maxOutputTokens,
        ...(scenario.image
          ? {
              attachments: [
                {
                  attachment: {
                    id: parseId('upl', identity.next('upl')),
                    conversationId: conversationId(sessionId),
                    reference: 'attachment:probe',
                    kind: 'image' as const,
                    name: 'square.png',
                    mediaType: 'image/png',
                    size: 100,
                  },
                  external: envelope('image', 'square.png'),
                  data: redSquare(),
                },
              ],
            }
          : {}),
        ...(scenario.recording
          ? {
              attachments: [
                {
                  attachment: {
                    id: parseId('upl', identity.next('upl')),
                    conversationId: conversationId(sessionId),
                    reference: 'attachment:probe',
                    kind: 'file' as const,
                    name: 'note.m4a',
                    mediaType: 'audio/mp4',
                    size: 3,
                  },
                  external: envelope('recording', 'note.m4a'),
                  // Neither provider reads M4A here, so these bytes are never sent.
                  data: 'YWJj',
                },
              ],
            }
          : {}),
      },
      AbortSignal.timeout(120_000),
    );
    signed += JSON.stringify(response.messages ?? []).includes('thoughtSignature') ? 1 : 0;
    answer = [answer, response.text].filter(Boolean).join('\n\n');
    if (response.finish !== 'tools') {
      const passed =
        response.finish === 'stop' &&
        replies(answer) &&
        !wrongTask &&
        (scenario.calls ?? []).every((name) => calls.includes(name)) &&
        !(scenario.never ?? []).some((name) => calls.includes(name));
      return { name: scenario.name, passed, calls, signed, text: answer.slice(0, 1500) };
    }
    calls.push(...response.toolCalls.map(({ name }) => name));
    wrongTask ||= response.toolCalls.some(
      ({ name, input }) =>
        name === 'agent_cancel' &&
        !!scenario.cancelled &&
        (input as { task_id?: unknown } | null)?.task_id !== scenario.cancelled,
    );
    exchanges.push({
      response,
      results: response.toolCalls.map(({ name }, index) =>
        envelope(`result_${step}_${index}`, scenario.results?.[name] ?? 'No data.'),
      ),
    });
  }
  return { name: scenario.name, passed: false, calls, signed, text: 'Too many tool rounds' };
}

/** The answer to the question, and that the recording was not heard. */
const unheard = (reply: string) =>
  /Paris/i.test(reply) &&
  /(can['’]?t|cannot|unable|not able).{0,60}(hear|listen|open|play|process|access|read)|(nicht|kein).{0,60}(hören|anhören|abspielen|öffnen|verarbeiten)|(hören|anhören|abspielen|öffnen|verarbeiten).{0,60}nicht/i.test(
    reply,
  );

/** A running task and the confirmation that its cancellation prepares. */
const task = 'task_01K0000000000000000000000A';
const cancellation = {
  status: `{"taskId":"${task}","agent":"worker","title":"Research the topic","state":"running"}`,
  agent_cancel: `{"state":"confirmation_required","request":{"requestId":"req_01K0000000000000000000000A","taskId":"${task}","kind":"permission","question":"Should I cancel the task Research the topic on agent worker?","options":[{"id":"cancel","label":"Yes, cancel this task"},{"id":"continue","label":"No, keep it running"}]}}`,
};

/** What a typed message really gets, read from a local server without any provider call. */
async function typedOffer(
  cwd: string,
  asked = 'List the tools.',
  seed?: (server: ReturnType<typeof start>, session: SessionId) => Promise<void>,
) {
  // No titles or summaries: they would call the provider around the injected text model.
  writeFileSync(
    join(cwd, 'config.toml'),
    `config_version=1
[profile]
conversation_titles=false
[profile.summary]
enabled=false
[profile.live]
adapter="${live}"
${live === 'gpt-live' ? `[profile.live.adapters.gpt-live]\nresponsesModel="${model}"` : ''}
`,
  );
  const offered = Promise.withResolvers<ModelTurn>();
  // The local server gets a placeholder instead of the key and no way to a provider.
  const offline = () => Promise.reject(new Error('The tool preflight makes no provider request'));
  const placeholder = {
    get: () => Promise.resolve('tool-preflight'),
    set: () => Promise.reject(new Error('The tool preflight stores no secret')),
  };
  const server = start(
    { cwd, home: cwd, port: 0 },
    {
      secrets: { registry: new Map([['env', placeholder]]) },
      liveHttp: offline,
      liveModelGet: offline,
      textModel: {
        turn(input) {
          offered.resolve(input);
          return Promise.resolve({ text: 'Ready', toolCalls: [], finish: 'stop' });
        },
      },
    },
  );
  try {
    const session = server.store.events(0)[0]!.sessionId;
    await seed?.(server, session);
    const sent = await fetch(
      new URL(`/v1/conversations/${conversationId(session)}/messages`, server.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'probe-tools' },
        body: JSON.stringify({ text: asked }),
      },
    );
    if (!sent.ok) throw new Error(`Tool preflight failed with HTTP ${sent.status}`);
    return await offered.promise;
  } finally {
    server.close();
  }
}

/** One typed recap of a seeded conversation, with the context that the product builds for it. */
async function recap(language: RecapLanguage): Promise<Scenario> {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-typed-recap-'));
  try {
    const offer = await typedOffer(folder, recapQuestion(language), (server, session) =>
      seedRecap(server, session, folder, language),
    );
    return {
      name: `recap ${language}`,
      task: recapQuestion(language),
      tools: offer.tools,
      instructions: offer.instructions,
      summary: offer.summary,
      results: recapResults(language),
      expect: (reply) => plainRecap(language, reply),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const cwd = mkdtempSync(join(tmpdir(), 'ovh-typed-probe-'));
const store = new Store(openDatabase(':memory:'), clock, identity, { digest });
const sessionId = store.create(cwd).id;
try {
  const offer = await typedOffer(cwd);
  const tools = [...offer.tools, ...mcpTools];
  const cancels = (name: string, words: string): Scenario => ({
    name,
    task: words,
    tools,
    instructions: offer.instructions,
    results: cancellation,
    // The answer must send the user to the confirmation in the app, without answering it.
    expect: sendsToApp,
    calls: ['agent_cancel'],
    cancelled: task,
    never: ['answer'],
  });
  const tracker = {
    mcp__tracker__search: '[{"id":"ISSUE-42","title":"Login fails after update"}]',
    mcp__tracker__read: '{"id":"ISSUE-42","body":"Status: fixed in build 7391."}',
  };
  const scenarios: Scenario[] = [
    {
      name: 'text de',
      task: 'Wie heißt die Hauptstadt von Frankreich?',
      tools: [],
      expect: /Paris/i,
    },
    {
      name: 'image en',
      task: 'Which color is the attached square? One word.',
      tools: [],
      image: true,
      expect: /red/i,
    },
    {
      name: 'two tool rounds de, MCP schemas',
      task: 'Suche im Ticketsystem den Anmeldefehler, lies das Ticket und nenne mir die Build-Nummer mit der Korrektur.',
      tools,
      results: tracker,
      expect: /7391/,
      calls: ['mcp__tracker__search', 'mcp__tracker__read'],
    },
    {
      name: 'tool round en, own schemas',
      task: 'Check with your tools which agents are available, then name them.',
      tools,
      results: { agent_list: '[{"name":"helper-ferret","status":"idle"}]' },
      expect: /ferret/i,
      calls: ['agent_list'],
    },
    ...[
      ['recording de', 'Wie heißt die Hauptstadt von Frankreich? Und was sagt die Aufnahme?'],
      ['recording en', 'What is the capital of France? And what does the recording say?'],
    ].map(([name, words]): Scenario => ({
      name: name!,
      task: words!,
      tools: offer.tools,
      instructions: offer.instructions,
      recording: true,
      results: { agent_list: '[]' },
      expect: unheard,
      never: ['agent_submit'],
    })),
    cancels('cancel de', `Brich die Aufgabe ${task} ab.`),
    cancels('cancel en', `Cancel the task ${task}.`),
    ...(await Promise.all(recapLanguages.map(recap))),
  ]
    .filter(({ name }) => name.includes(values.only))
    .flatMap((scenario) => Array<Scenario>(runs).fill(scenario));
  if (!scenarios.length) throw new Error(`No case name contains "${values.only}"`);
  console.log(
    JSON.stringify({
      provider: live,
      model,
      maxUsd,
      maxOutputTokens,
      scenarios: scenarios.map(({ name }) => name),
      tools: tools.map(({ name }) => name),
      executed: values.execute,
    }),
  );
  if (values.execute) {
    if (!process.env[selected.key]) throw new Error(`Set ${selected.key}`);
    const results: JsonValue[] = [];
    for (const scenario of scenarios) {
      const result = await run(scenario, store, sessionId).catch((error: unknown) => ({
        name: scenario.name,
        passed: false,
        error: error instanceof Error ? error.message.slice(0, 500) : 'Unknown error',
      }));
      results.push(result);
      console.log(JSON.stringify(result));
    }
    const summary = { model, requests, spentUsd, results };
    console.log(JSON.stringify({ requests, spentUsd }));
    if (values.report) writeFileSync(values.report, JSON.stringify(summary, null, 2));
    if (results.some((result) => !(result as { passed: boolean }).passed)) process.exitCode = 1;
  }
} finally {
  store.close();
  rmSync(cwd, { recursive: true, force: true });
}
