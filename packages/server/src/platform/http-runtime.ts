import type {
  HttpRequest,
  HttpRuntime,
  JsonValue,
  RuntimeConfig,
  SecretStore,
} from '@ovh/core/contracts';
import { HttpResults } from './http-results';
import { requestHttp } from './http-network';
import type { HttpNetworkRequest, HttpResponse } from './http-network';

export class DeclarativeHttp implements HttpRuntime {
  private readonly results: HttpResults;
  private readonly lifetime = new AbortController();
  constructor(
    private readonly options: {
      root: string;
      config: NonNullable<RuntimeConfig['profile']['tools']>;
      secrets: Pick<SecretStore, 'get'>;
      request?: (input: HttpNetworkRequest) => Promise<HttpResponse>;
      credentialed?: (tool: string) => () => void;
    },
  ) {
    this.results = new HttpResults({
      root: options.root,
      capacity: options.config.http_storage_bytes ?? 268435456,
      pageChars: options.config.http_page_chars ?? 16000,
      ttlMs: options.config.http_result_ttl_ms ?? 3600000,
    });
  }
  async execute(input: HttpRequest, signal?: AbortSignal): Promise<JsonValue> {
    const abort = AbortSignal.any([
      this.lifetime.signal,
      ...(signal ? [signal] : []),
      AbortSignal.timeout(this.options.config.http_timeout_ms ?? 120000),
    ]);
    const secrets: string[] = [];
    const headers: { [key: string]: string } = {};
    for (const [name, value] of Object.entries(input.headers)) {
      if (typeof value === 'string') headers[name] = value;
      else {
        const secret = await this.credential(value.secret);
        if (!secret) throw new Error(`HTTP credential unavailable: ${value.secret}`);
        secrets.push(secret);
        headers[name] = `${value.prefix ?? ''}${secret}`;
      }
      if (/[\r\n]/.test(headers[name])) throw new Error('Invalid HTTP header value');
    }
    const redact = (text: string) =>
      secrets.reduce((result, value) => result.split(value).join('[secret]'), text);
    let failure: string;
    try {
      const response = await this.follow(input, headers, abort);
      return this.results.save(redact(response.text), {
        url: redact(input.url),
        status: response.status,
        isError: response.status >= 400,
        contentType: redact(response.contentType),
        method: input.tool.method,
        effect: ['GET', 'HEAD', 'OPTIONS'].includes(input.tool.method) ? 'read' : 'write',
        effectGuarantee: 'gated',
      });
    } catch (error) {
      failure = redact(error instanceof Error ? error.message : 'HTTP request failed');
    }
    // Do not retain an unsanitized transport error as a cause or stack.
    throw new Error(failure);
  }

  private async follow(
    input: HttpRequest,
    headers: { [key: string]: string },
    signal: AbortSignal,
  ): Promise<HttpResponse> {
    let url = new URL(input.url);
    const origin = url.origin;
    const request = this.options.request ?? requestHttp;
    const max = this.options.config.http_max_redirects ?? 10;
    for (let hop = 0; hop <= max; hop++) {
      signal.throwIfAborted();
      const observe = this.beginUsage(input);
      const response = await request({
        url,
        method: input.tool.method,
        headers,
        ...(input.body === undefined ? {} : { body: input.body }),
        privateNetwork: privateNetwork(input, url),
        maxBytes: this.options.config.http_response_bytes ?? 67108864,
        signal,
      });
      observe?.();
      if (![301, 302, 303, 307, 308].includes(response.status) || !response.location)
        return response;
      if (!input.tool.allow_redirects) throw new Error('HTTP redirects are not approved');
      if (
        !['GET', 'HEAD', 'OPTIONS'].includes(input.tool.method) &&
        ![307, 308].includes(response.status)
      )
        throw new Error('HTTP write redirect would change method');
      const next = new URL(response.location, url);
      if (next.origin !== origin) {
        // Cross-origin forwarding is allowed only without any configured headers or body.
        if (Object.keys(headers).length || input.body !== undefined)
          throw new Error('HTTP redirect cannot forward credentials or body to another origin');
      }
      url = next;
    }
    throw new Error('HTTP redirect limit exceeded');
  }
  private beginUsage(input: HttpRequest) {
    if (Object.values(input.headers).some((value) => typeof value !== 'string'))
      return this.options.credentialed?.(input.tool.name);
  }

  private async credential(reference: string): Promise<string | undefined> {
    try {
      return await this.options.secrets.get(reference.slice('secret:'.length));
    } catch {
      throw new Error(`HTTP credential unavailable: ${reference}`);
    }
  }
  page(id: string, offset: number, length?: number): JsonValue {
    return this.results.page(id, offset, length);
  }
  close(): void {
    this.lifetime.abort();
    this.results.close();
  }
}

function privateNetwork(input: HttpRequest, url: URL): boolean {
  return (
    input.tool.allow_private_network === true &&
    url.origin === new URL(input.url).origin &&
    (input.privateOrigins === undefined || input.privateOrigins.includes(url.origin))
  );
}
