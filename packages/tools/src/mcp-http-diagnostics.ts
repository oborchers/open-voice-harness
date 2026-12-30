import { redactDiagnostic, type McpObservation, type McpRuntime } from '@ovh/core/contracts';
import { carriesCallerWords } from './mcp-diagnostic-context';

type HttpFailure = Pick<McpObservation, 'reason' | 'code' | 'errorClass' | 'httpMethod'> &
  Partial<Pick<McpObservation, 'rpcMethod' | 'sessionIdHash' | 'responseExcerpt'>>;

/** Record the failed exchange before the SDK discards its HTTP response. */
export function mcpHttpDiagnostics(
  fetch: McpRuntime['fetch'],
  options: {
    hash: (text: string) => string;
    redact: (text: string) => string;
    observe: (event: HttpFailure) => void;
    scheduler: McpRuntime['scheduler'];
  },
): McpRuntime['fetch'] {
  return async (url, init, limits) => {
    const response = await fetch(url, init, limits);
    if (response.ok) return response;
    try {
      const headers = new Headers(init?.headers);
      const session = headers.get('mcp-session-id');
      const authorization = headers.get('authorization');
      const body = carriesCallerWords(init?.body)
        ? ''
        : await errorBody(response, options.scheduler);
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

/** A diagnostic never waits for the full error stream or buffers an unbounded body. */
async function errorBody(response: Response, scheduler: McpRuntime['scheduler']): Promise<string> {
  const reader = response.clone().body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  const deadline = Promise.withResolvers<undefined>();
  const cancelDeadline = scheduler.after(100, () => deadline.resolve(undefined));
  try {
    while (bytes < 4096) {
      const part = await Promise.race([reader.read().catch(() => undefined), deadline.promise]);
      if (!part || part.done) break;
      const bounded = part.value.subarray(0, 4096 - bytes);
      bytes += bounded.byteLength;
      text += decoder.decode(bounded, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    cancelDeadline();
    // A cloned branch's cancellation can wait for the SDK's original branch. Do not await it.
    void reader.cancel().catch(() => {});
  }
}

function rpcMethod(body: BodyInit | null | undefined): { rpcMethod?: string } {
  if (typeof body !== 'string') return {};
  const parsed = JSON.parse(body) as { method?: unknown };
  return typeof parsed.method === 'string' ? { rpcMethod: parsed.method } : {};
}
