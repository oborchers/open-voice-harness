import type { LiveModelCatalogPorts, RegisteredLiveAdapter } from '@ovh/core/contracts';
import { gptAuthorization } from './gpt-transport';
import { object } from './protocol';
import { gptLiveModels } from './gpt-capabilities';
import { responsesModel } from './responses-models';
import {
  geminiInteractionModels,
  geminiModels,
  geminiTextModels,
  removedGeminiModel,
} from './gemini-models';

// The Live create-session reference lists these models for the protocol this adapter uses.
const documentedGptLive = new Set<string>(gptLiveModels.map(({ value }) => value));
const openAiModelsUrl = 'https://api.openai.com/v1/models';
const geminiModelsUrl = 'https://generativelanguage.googleapis.com/v1beta/models';

// Exact IDs with documented Responses, text, image and function support.
// The listing provides availability only. Effort metadata has its own matrix.
const additionalResponsesModels = new Set([
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-5.5',
  'gpt-5.4',
  'gpt-4.1',
  'gpt-4.1-mini',
  'gpt-4o',
]);

export function adapterModelCatalog(definition: RegisteredLiveAdapter):
  | {
      endpoint: string;
      list: (ports: LiveModelCatalogPorts) => Promise<string[]>;
      fields: Record<string, (models: string[]) => string[]>;
    }
  | undefined {
  const list = definition.listModels?.bind(definition);
  if (!list) return;
  const { id } = definition.descriptor;
  const passthrough = (models: string[]) => models;
  if (id === 'gpt-live')
    return {
      endpoint: openAiModelsUrl,
      list: listOpenAiModels,
      fields: {
        model: gptLiveCatalog,
        responsesModel: (models: string[]) => models.filter(supportedResponsesModel),
      },
    };
  if (id === 'gemini-live')
    return { endpoint: geminiModelsUrl, list, fields: { model: geminiLiveCatalog } };
  return { endpoint: id, list, fields: { model: passthrough } };
}

/** The text model list of an adapter whose settings name no text model. */
export function adapterTextCatalog({ descriptor }: RegisteredLiveAdapter) {
  if (descriptor.id !== 'gemini-live') return;
  return { endpoint: `${geminiModelsUrl}?generateContent`, list: listGeminiTextModels };
}

/** Lists the text models that a voice provider's key can reach. */
export function textModelList(adapter: string) {
  if (adapter === 'gpt-live') return listOpenAiModels;
  if (adapter === 'gemini-live') return listGeminiTextModels;
}

export function supportedResponsesModel(id: string): boolean {
  return responsesModel(id) !== undefined || additionalResponsesModels.has(id);
}

export async function listOpenAiModels(ports: LiveModelCatalogPorts): Promise<string[]> {
  const page = object(await ports.get(openAiModelsUrl, gptAuthorization(ports.secret('api_key'))))[
    'data'
  ];
  if (!Array.isArray(page)) throw new Error('Invalid OpenAI model list');
  return page
    .map((item) => object(item)['id'])
    .filter((id): id is string => typeof id === 'string');
}

function gptLiveCatalog(models: readonly string[]): string[] {
  return models.filter((id) => documentedGptLive.has(id));
}

export async function listGptLiveModels(ports: LiveModelCatalogPorts): Promise<string[]> {
  return gptLiveCatalog(await listOpenAiModels(ports));
}

/** The list also names models of Google's other Live API, which this adapter cannot connect to. */
function geminiLiveCatalog(models: readonly string[]): string[] {
  return models.filter((id) => geminiInteractionModels.includes(id));
}

export function latestModelGeneration(models: readonly string[]): string[] {
  const generation = (id: string) => Number(/^(?:gpt(?:-live)?|gemini)-(\d+)/.exec(id)?.[1] ?? 0);
  const highest = models.reduce((current, id) => Math.max(current, generation(id)), 0);
  // gemini-live-1 carries no numbered generation, so its exact ID is recommended as well.
  return models.filter((id) => id === geminiModels[0] || generation(id) === highest);
}

export function listGeminiLiveModels(ports: LiveModelCatalogPorts): Promise<string[]> {
  return listGeminiModels(ports, 'bidiGenerateContent');
}

async function listGeminiTextModels(ports: LiveModelCatalogPorts): Promise<string[]> {
  const listed = new Set(await listGeminiModels(ports, 'generateContent'));
  return geminiTextModels.map(({ id }) => id).filter((id) => listed.has(id));
}

async function listGeminiModels(ports: LiveModelCatalogPorts, method: string): Promise<string[]> {
  const authorization = { header: 'x-goog-api-key', secret: ports.secret('api_key') };
  const url = new URL(geminiModelsUrl);
  const models = new Set<string>();
  const tokens = new Set<string>();
  for (;;) {
    const body = await ports.get(url.href, authorization);
    const page = object(body);
    const rows = page['models'] ?? [];
    if (page !== body || !Array.isArray(rows)) throw new Error('Invalid Gemini model list');
    for (const item of rows) {
      const row = object(item);
      const methods = row['supportedGenerationMethods'];
      const name = row['name'];
      // Google names no methods for gemini-live-1, so only a list without this one rules a model out.
      if (
        (!Array.isArray(methods) || methods.includes(method)) &&
        typeof name === 'string' &&
        name !== `models/${removedGeminiModel}` &&
        /^models\/[a-zA-Z0-9._-]+$/.test(name) &&
        !/(?:^|[-_])(?:translat\w*|transcri\w*|robotics)(?:[-_]|$)/i.test(name)
      )
        models.add(name.slice(7));
    }
    const token = page['nextPageToken'];
    if (typeof token !== 'string' || !token) return [...models];
    if (tokens.has(token)) throw new Error('Repeated Gemini model page');
    tokens.add(token);
    url.searchParams.set('pageToken', token);
  }
}

export function geminiInvalidKey(body: unknown): boolean {
  const details = object(object(body)['error'])['details'];
  return (
    Array.isArray(details) &&
    details.some((detail) => object(detail)['reason'] === 'API_KEY_INVALID')
  );
}
