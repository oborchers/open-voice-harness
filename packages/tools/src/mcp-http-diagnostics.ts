import { redactDiagnostic, type McpObservation, type McpRuntime } from '@ovh/core/contracts';

type HttpFailure = Pick<McpObservation, 'reason' | 'code' | 'errorClass' | 'httpMethod'> &
  Partial<Pick<McpObservation, 'rpcMethod' | 'sessionIdHash' | 'responseExcerpt'>>;

/** Record the failed exchange before the SDK discards its HTTP response. */
export function mcpHttpDiagnostics(
  fetch: McpRuntime['fetch'],
  options: {
    hash: (text: string) => string;
    redact: (text: string) => string;
    observe: (event: HttpFailure) => void;
  },
): McpRuntime['fetch'] {
  return async (url, init, limits) => {
    const response = await fetch(url, init, limits);
    if (response.ok) return response;
    try {
      const headers = new Headers(init?.headers);
      const session = headers.get('mcp-session-id');
      const authorization = headers.get('authorization');
      const body = await response
        .clone()
        .text()
        .catch(() => '');
      const excerpt = redactDiagnostic(options.redact(body), [
        session ?? '',
        authorization ?? '',
        authorization?.replace(/^\S+\s+/, '') ?? '',
      ]);
      options.observe({
        reason: 'unknown',
        errorClass: 'http',
        code: response.status,
        httpMethod: init?.method ?? 'GET',
        ...rpcMethod(init?.body),
        ...(session ? { sessionIdHash: options.hash(session) } : {}),
        responseExcerpt: Array.from(excerpt).slice(0, 300).join(''),
      });
    } catch {
      // Observation must never replace a response or change whether a call is repeated.
    }
    return response;
  };
}

function rpcMethod(body: BodyInit | null | undefined): { rpcMethod?: string } {
  if (typeof body !== 'string') return {};
  const parsed = JSON.parse(body) as { method?: unknown };
  return typeof parsed.method === 'string' ? { rpcMethod: parsed.method } : {};
}
