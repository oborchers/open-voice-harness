/**
 * Explicit paid probe for titles and summaries of both voice providers. It sends nothing
 * without --execute, never retries and reserves the worst-case price of each request first.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { internalEnvelope, parseSummaryResult, profileText, taskText } from '@ovh/core';
import type { ModelConfig, ModelHttp } from '@ovh/core/contracts';
import {
  backgroundModels,
  ModelSummarizer,
  modelPrice,
  sdkModelProvider,
  summaryInstructions,
} from '@ovh/live';
import { titleInstructions } from '../../packages/server/src/ingress/conversation-titles';
import { titleTurn } from '../../packages/server/src/ingress/title-request';
import { book } from './tool-choice/ledger';

const { values } = parseArgs({
  options: {
    'max-usd': { type: 'string' },
    provider: { type: 'string', default: 'both' },
    report: { type: 'string' },
    execute: { type: 'boolean', default: false },
  },
});
const maxUsd = Number(values['max-usd']);
const providers = [
  { name: 'openai', adapter: 'gpt-live', key: 'OPENAI_API_KEY' },
  { name: 'gemini', adapter: 'gemini-live', key: 'GEMINI_API_KEY' },
].filter(({ name }) => values.provider === 'both' || values.provider === name);
if (!(maxUsd > 0 && maxUsd <= 2) || !providers.length)
  throw new Error(
    'Usage: titles-summaries-probe.ts --max-usd <0..2> [--provider openai|gemini|both] [--report <file>] [--execute]',
  );

type Conversation = {
  name: string;
  language: 'de' | 'en';
  entries: { role: 'user' | 'assistant'; text: string }[];
  /** Names and numbers that a summary must keep. */
  facts: string[];
  previous?: { conversation: string; important: string };
};
const conversations: Conversation[] = [
  {
    name: 'garden',
    language: 'de',
    entries: [
      { role: 'user', text: 'Ich will im März zwei Hochbeete bauen. Wie viel Erde brauche ich?' },
      {
        role: 'assistant',
        text: 'Bei 200 mal 80 Zentimetern und 70 Zentimetern Höhe sind es je etwa 1100 Liter, zusammen 2200 Liter.',
      },
      { role: 'user', text: 'Frag bitte noch Jonas, ob er das Holz aus Lärche bestellen kann.' },
      { role: 'assistant', text: 'Die Frage an Jonas ist noch offen.' },
    ],
    facts: ['2200', 'Jonas'],
  },
  {
    name: 'move',
    language: 'de',
    previous: {
      conversation: 'Der Umzug ist für den 14. Juni geplant.',
      important: 'Ein Transporter ist noch nicht gebucht.',
    },
    entries: [
      { role: 'user', text: 'Der Transporter ist jetzt gebucht, für 89 Euro bei Frau Berger.' },
      { role: 'assistant', text: 'Gut. Damit fehlen noch 30 Umzugskartons.' },
    ],
    facts: ['14', '89', 'Berger', '30'],
  },
  {
    name: 'talk',
    language: 'en',
    entries: [
      { role: 'user', text: 'My conference talk is on April 9 and runs 25 minutes.' },
      { role: 'assistant', text: 'Then plan about 18 slides and keep 5 minutes for questions.' },
      { role: 'user', text: 'Priya still has to approve the customer example.' },
    ],
    facts: ['25', 'Priya'],
  },
  {
    name: 'bike',
    language: 'en',
    entries: [
      { role: 'user', text: 'The rear brake of my bike squeals since the rain.' },
      {
        role: 'assistant',
        text: 'Clean the rotor with alcohol first. If it stays, replace the pads, about 20 euros.',
      },
    ],
    facts: ['20'],
  },
];

const time = '2026-12-26T12:00:00Z';
const signal = () => AbortSignal.timeout(60_000);
/** Confirmed costs, plus the full reservation of every request without a usage report. */
let spentUsd = 0;
let openUsd = 0;
let requests = 0;

/** Bytes of the request overestimate its input tokens. */
function capped(model: string, outputTokens: number): ModelHttp {
  return (url, init) => {
    const bytes = new TextEncoder().encode(init!.body as string).length;
    const worst = modelPrice(model, bytes, outputTokens)!.usd;
    if (spentUsd + worst > maxUsd) throw new Error(`Cost cap USD ${maxUsd} reached`);
    spentUsd += worst;
    openUsd = worst;
    requests++;
    return fetch(url, init);
  };
}

function textProvider(config: ModelConfig, key: string, outputTokens: number) {
  return sdkModelProvider({
    config,
    http: capped(config.model, outputTokens),
    maxRetries: 0,
    key: () => Promise.resolve(process.env[key]),
    usage: () => (usage) => {
      if (usage.usd === undefined) return;
      spentUsd += usage.usd - openUsd;
      openUsd = 0;
    },
  });
}

async function title({ adapter, key }: (typeof providers)[number], conversation: Conversation) {
  const { config, maxOutputTokens } = backgroundModels(adapter)!.title;
  const turn = titleTurn(titleInstructions, conversation.name, time, {
    language: conversation.language,
    user: conversation.entries[0]!.text,
    assistant: conversation.entries[1]!.text,
  });
  const result = await textProvider(config, key, maxOutputTokens).turn(
    { ...turn, maxOutputTokens },
    signal(),
  );
  const words = result.text.trim().split(/\s+/).filter(Boolean).length;
  return { passed: result.finish === 'stop' && words > 0 && words <= 8, text: result.text };
}

async function summary({ adapter, key }: (typeof providers)[number], conversation: Conversation) {
  const { config, contextTokens, outputTokens, budgetOutputTokens } =
    backgroundModels(adapter)!.summary;
  const model = new ModelSummarizer({
    provider: textProvider(config, key, budgetOutputTokens ?? outputTokens),
    model: config.model,
    instructions: profileText(summaryInstructions),
    task: taskText('Compact the conversation.'),
    contextTokens,
    outputTokens,
    ...(budgetOutputTokens === undefined ? {} : { maxOutputTokens: budgetOutputTokens }),
  });
  const input = internalEnvelope({
    id: `probe_${conversation.name}`,
    time,
    text: JSON.stringify({
      previous: conversation.previous,
      entries: conversation.entries,
      assistantPlayback: 'unknown',
    }),
  });
  const result = parseSummaryResult(await model.summarize(input, signal()));
  const text = `${result.summary.conversation} | important: ${result.summary.important}`;
  // "1.100" and "1,100" state the same number as "1100".
  const numbers = text.replace(/(\d)[.,'\xa0](?=\d{3}(?!\d))/g, '$1');
  const summaryLanguage = writtenLanguage(text);
  const passed =
    summaryLanguage === conversation.language &&
    conversation.facts.every((fact) => numbers.includes(fact));
  return { passed, summaryLanguage, text };
}

/** Frequent words of each language. Names and quoted terms of the other one do not decide. */
function writtenLanguage(text: string): Conversation['language'] {
  const german = text.match(/\b(der|das|und|ist|nicht|ein|eine|den|dem|mit|noch|wird|sind|zu)\b/gi);
  const english = text.match(/\b(the|and|is|not|of|for|with|still|has|are|to|be|will)\b/gi);
  return (german?.length ?? 0) > (english?.length ?? 0) ? 'de' : 'en';
}

const plan = providers.flatMap((provider) =>
  [title, summary].flatMap((run) =>
    conversations.map((conversation) => ({ provider, run, conversation })),
  ),
);
console.log(
  JSON.stringify({
    maxUsd,
    requests: plan.length,
    models: providers.map(({ adapter }) => backgroundModels(adapter)!.title.config.model),
    languages: conversations.map(({ name, language }) => `${name}:${language}`),
    executed: values.execute,
  }),
);
if (values.execute) {
  for (const { key } of providers) if (!process.env[key]) throw new Error(`Set ${key}`);
  const settle = book('titles-summaries', providers.map(({ name }) => name).join(), maxUsd);
  const results: Record<string, unknown>[] = [];
  const started = performance.now();
  for (const { provider, run, conversation } of plan) {
    const begin = performance.now();
    const before = spentUsd;
    const outcome = await run(provider, conversation).catch((error: unknown) => ({
      passed: false,
      text: error instanceof Error ? error.message.slice(0, 500) : 'Unknown error',
    }));
    const result = {
      provider: provider.name,
      kind: run.name,
      conversation: conversation.name,
      language: conversation.language,
      ms: Math.round(performance.now() - begin),
      usd: Number((spentUsd - before).toFixed(6)),
      ...outcome,
    };
    results.push(result);
    console.log(JSON.stringify(result));
  }
  settle(spentUsd);
  const total = { requests, spentUsd, ms: Math.round(performance.now() - started) };
  console.log(JSON.stringify(total));
  if (values.report) writeFileSync(values.report, JSON.stringify({ ...total, results }, null, 2));
  if (results.some(({ passed }) => !passed)) process.exitCode = 1;
}
