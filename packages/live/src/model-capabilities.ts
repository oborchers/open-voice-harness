import type { ModelCapabilities, ModelConfig, ModelHttp } from '@ovh/core/contracts';

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
function price(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}
interface CatalogModel {
  id?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
}
const catalogs = new WeakMap<ModelHttp, { expiresAt: number; models: CatalogModel[] }>();
async function catalog(http: ModelHttp, signal: AbortSignal, now: () => number) {
  const cached = catalogs.get(http);
  if (cached && cached.expiresAt > now()) return cached.models;
  const response = await http('https://openrouter.ai/api/v1/models', { signal });
  if (!response.ok) return;
  const body = (await response.json()) as { data?: CatalogModel[] };
  if (!Array.isArray(body.data)) return;
  catalogs.set(http, { models: body.data, expiresAt: now() + 3600000 });
  return body.data;
}
/** Only a known metadata endpoint is queried. Other providers use explicit profile capabilities. */
export async function modelCapabilities(
  config: ModelConfig,
  http: ModelHttp,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<ModelCapabilities> {
  signal.throwIfAborted();
  let entry: CatalogModel | undefined;
  if (openRouter(config)) {
    try {
      entry = (await catalog(http, signal, now))?.find((model) => model.id === config.model);
    } catch {
      signal.throwIfAborted();
    }
  }
  return capabilities(entry, config);
}
function windowCapabilities(
  entry: CatalogModel | undefined,
  config: ModelConfig,
): ModelCapabilities {
  const contextWindowTokens = config.context_window_tokens ?? positive(entry?.context_length);
  const maxOutputTokens = config.max_output_tokens;
  return {
    ...(contextWindowTokens === undefined
      ? { warning: 'Model context window unknown; provider context errors trigger compaction.' }
      : { contextWindowTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  };
}
export function openRouter(config: ModelConfig): boolean {
  const base = config.base_url ? new URL(config.base_url) : undefined;
  return base?.origin === 'https://openrouter.ai' && base.pathname.replace(/\/$/, '') === '/api/v1';
}

export function cachedModelRates(config: ModelConfig, http: ModelHttp) {
  const cached = catalogs.get(http);
  const entry =
    openRouter(config) && cached && cached.expiresAt > Date.now()
      ? cached.models.find(({ id }) => id === config.model)
      : undefined;
  return modelRates(entry, config);
}

function modelRates(entry: CatalogModel | undefined, config: ModelConfig) {
  const inputCostPerToken = price(entry?.pricing?.prompt) ?? config.input_cost_per_token;
  const outputCostPerToken = price(entry?.pricing?.completion) ?? config.output_cost_per_token;
  return {
    ...(inputCostPerToken === undefined ? {} : { inputCostPerToken }),
    ...(outputCostPerToken === undefined ? {} : { outputCostPerToken }),
  };
}

function capabilities(entry: CatalogModel | undefined, config: ModelConfig): ModelCapabilities {
  return { ...windowCapabilities(entry, config), ...modelRates(entry, config) };
}
