import { number } from './protocol';
import type {
  JsonValue,
  SearchBackend,
  SearchConfig,
  SearchHttp,
  SearchResult,
  SlotResolver,
  WebSearchInput,
} from '@ovh/core/contracts';

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
/** Only search metadata crosses this adapter. Full page content belongs to web_fetch. */
export function searchResults(value: unknown, count: number): SearchResult[] {
  if (!Array.isArray(value)) throw new Error('Invalid search results');
  const results: SearchResult[] = [];
  for (const item of value) {
    const result = object(item);
    let url: URL;
    try {
      url = new URL(String(result['url']));
    } catch {
      continue;
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
    results.push({
      title: text(result['title']),
      url: url.href,
      snippet: text(result['snippet']),
    });
    if (results.length >= count) break;
  }
  return results;
}
function rows(body: unknown, provider: SearchConfig['provider']): unknown[] {
  const data = object(body);
  const found = provider === 'brave' ? object(data['web'])['results'] : data['results'];
  if (!Array.isArray(found)) throw new Error('Invalid search response');
  return found.map((item: unknown) => {
    const row = object(item);
    const highlights = row['highlights'];
    const snippet =
      provider === 'brave'
        ? row['description']
        : provider === 'exa' && Array.isArray(highlights)
          ? highlights.filter((v): v is string => typeof v === 'string').join(' ')
          : row['content'];
    return { title: row['title'], url: row['url'], snippet };
  });
}
export function searchNeedsKey(config: SearchConfig | undefined): boolean {
  return config !== undefined && ['brave', 'tavily', 'exa'].includes(config.provider);
}
export function validateSearchConfig(
  config: SearchConfig | undefined,
  validateSecretName: (name: string) => void,
): void {
  if (!config) return;
  if (!['brave', 'tavily', 'exa', 'searxng', 'mcp'].includes(config.provider))
    throw new Error('Unknown search provider');
  if (!searchNeedsKey(config)) return;
  const reference = /^(secret|env):(.+)$/.exec(config.api_key ?? '');
  try {
    if (!reference || (reference[1] === 'env' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(reference[2]!)))
      throw new Error('Invalid reference');
    validateSecretName(reference[2]!);
  } catch {
    throw new Error(
      `Search provider ${config.provider} requires a valid api_key credential reference`,
    );
  }
}
async function responseJson(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty search response');
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new Error('Search response exceeds byte limit');
      parts.push(part.value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  } finally {
    await reader.cancel();
  }
}
function request(
  config: SearchConfig,
  input: WebSearchInput,
  credential?: string,
): [URL, RequestInit] {
  const count = input.count ?? 5;
  if (config.provider === 'brave') {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({
      q: input.query,
      count: String(count),
      result_filter: 'web',
      text_decorations: 'false',
    }).toString();
    return [url, { headers: { 'X-Subscription-Token': credential! } }];
  }
  if (config.provider === 'searxng') {
    if (!config.base_url) throw new Error('SearXNG base_url required');
    const url = new URL('search', config.base_url.replace(/\/?$/, '/'));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Invalid SearXNG URL');
    url.search = new URLSearchParams({
      q: input.query,
      format: 'json',
      categories: 'general',
    }).toString();
    return [url, {}];
  }
  if (config.provider !== 'tavily' && config.provider !== 'exa')
    throw new Error('Unknown search provider');
  const tavily = config.provider === 'tavily';
  return [
    new URL(tavily ? 'https://api.tavily.com/search' : 'https://api.exa.ai/search'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(tavily ? { Authorization: `Bearer ${credential!}` } : { 'x-api-key': credential! }),
      },
      body: JSON.stringify(
        tavily
          ? {
              query: input.query,
              search_depth: 'basic',
              max_results: count,
              chunks_per_source: 1,
              include_answer: false,
              include_raw_content: false,
              include_images: false,
              auto_parameters: false,
              include_usage: true,
            }
          : {
              query: input.query,
              type: 'auto',
              numResults: count,
              contents: { highlights: true },
            },
      ),
    },
  ];
}
function mcpResults(body: unknown, count: number): SearchResult[] {
  const value = object(body);
  const status = value['status'];
  if (status !== undefined && status !== 'ok' && status !== 'succeeded')
    throw new Error('MCP search failed');
  return searchResults(value['results'], count);
}
interface SearchUsage {
  usd?: number;
  estimated?: true;
  credits?: number;
}

function readSearchUsage(
  provider: SearchConfig['provider'],
  body: unknown,
): SearchUsage | undefined {
  const data = object(body);
  if (provider === 'exa') {
    const usd = number(object(data['costDollars'])['total']);
    if (usd !== undefined && usd >= 0) return { usd, estimated: true };
  } else if (provider === 'tavily') {
    const credits = number(object(data['usage'])['credits']);
    if (credits !== undefined && credits >= 0) return { credits };
  }
}

interface SearchPorts {
  secret: SlotResolver;
  http?: SearchHttp | undefined;
  mcp?: (input: JsonValue, signal: AbortSignal) => Promise<JsonValue>;
  dispatched?: () => (usage?: SearchUsage) => void;
}

export async function searchWeb(
  config: SearchConfig,
  input: WebSearchInput,
  ports: SearchPorts,
  signal: AbortSignal,
): Promise<JsonValue> {
  signal.throwIfAborted();
  let results: SearchResult[];
  if (config.provider === 'mcp') {
    if (!ports.mcp) throw new Error('MCP search unavailable');
    const args: Record<string, JsonValue> = { [config.mcp_query_argument ?? 'query']: input.query };
    if (config.mcp_count_argument) args[config.mcp_count_argument] = input.count ?? 5;
    results = mcpResults(await ports.mcp(args, signal), input.count ?? 5);
  } else {
    const body = await searchHttpResult(config, input, ports, signal);
    results = searchResults(rows(body, config.provider), input.count ?? 5);
  }
  return { provider: config.provider, results: results.map((result) => ({ ...result })) };
}

async function searchHttpResult(
  config: SearchConfig,
  input: WebSearchInput,
  ports: SearchPorts,
  signal: AbortSignal,
): Promise<unknown> {
  const credential = searchNeedsKey(config) ? await ports.secret('api_key')() : undefined;
  signal.throwIfAborted();
  const [url, init] = request(config, input, credential);
  try {
    if (!ports.http) throw new Error('No search HTTP transport');
    const observe = ports.dispatched?.();
    const response = await ports.http(url, { ...init, signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Search HTTP failure');
    }
    const body = await responseJson(response, config.response_bytes ?? 8388608);
    observe?.(readSearchUsage(config.provider, body));
    return body;
  } catch {
    throw new Error(`Search provider ${config.provider} unavailable`);
  }
}

export const searchBackends: ReadonlyMap<string, SearchBackend> = new Map([
  ['openai-hosted', () => [{ type: 'web_search' }]],
  ['disabled', () => []],
  ['builtin', () => []],
]);
