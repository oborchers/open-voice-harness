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
  top_provider?: { context_length?: number; max_completion_tokens?: number };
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
  const base = config.base_url ? new URL(config.base_url) : undefined;
  if (base?.origin === 'https://openrouter.ai' && base.pathname.replace(/\/$/, '') === '/api/v1') {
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
  const contextWindowTokens =
    positive(entry?.top_provider?.context_length) ??
    positive(entry?.context_length) ??
    config.context_window_tokens;
  const maxOutputTokens =
    positive(entry?.top_provider?.max_completion_tokens) ?? config.max_output_tokens;
  return {
    ...(contextWindowTokens === undefined
      ? { warning: 'Model context window unknown; provider context errors trigger compaction.' }
      : { contextWindowTokens }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  };
}
function capabilities(entry: CatalogModel | undefined, config: ModelConfig): ModelCapabilities {
  const inputCostPerToken = price(entry?.pricing?.prompt) ?? config.input_cost_per_token;
  const outputCostPerToken = price(entry?.pricing?.completion) ?? config.output_cost_per_token;
  return {
    ...windowCapabilities(entry, config),
    ...(inputCostPerToken === undefined ? {} : { inputCostPerToken }),
    ...(outputCostPerToken === undefined ? {} : { outputCostPerToken }),
  };
}
