import type { LiveModelCatalogPorts } from '@ovh/core/contracts';
import { gptAuthorization } from './gpt-transport';
import { object } from './protocol';
import { gptLiveModels } from './gpt-capabilities';

// The Live create-session reference lists these models for the protocol this adapter uses.
const documentedGptLive = new Set<string>(gptLiveModels.map(({ value }) => value));

export async function listGptLiveModels(ports: LiveModelCatalogPorts): Promise<string[]> {
  const page = object(
    await ports.get('https://api.openai.com/v1/models', gptAuthorization(ports.secret('api_key'))),
  )['data'];
  if (!Array.isArray(page)) throw new Error('Invalid OpenAI model list');
  return page
    .map((item) => object(item)['id'])
    .filter((id): id is string => typeof id === 'string' && documentedGptLive.has(id));
}

export async function listGeminiLiveModels(ports: LiveModelCatalogPorts): Promise<string[]> {
  const authorization = { header: 'x-goog-api-key', secret: ports.secret('api_key') };
  const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
  const models = new Set<string>();
  const tokens = new Set<string>();
  for (;;) {
    const page = object(await ports.get(url.href, authorization));
    if (!Array.isArray(page['models'])) throw new Error('Invalid Gemini model list');
    for (const item of page['models']) {
      const row = object(item);
      const methods = row['supportedGenerationMethods'];
      const name = row['name'];
      if (
        Array.isArray(methods) &&
        methods.includes('bidiGenerateContent') &&
        typeof name === 'string' &&
        /^models\/[a-zA-Z0-9._-]+$/.test(name)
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
