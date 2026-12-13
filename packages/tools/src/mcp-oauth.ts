import {
  auth,
  extractWWWAuthenticateParams,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import {
  OAuthTokensSchema,
  OAuthClientInformationSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {
  OAuthTokens,
  OAuthClientInformationMixed,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { JsonValue, McpRuntime, McpSource } from '@ovh/core/contracts';

export type McpLogin =
  | { status: 'needs auth'; authorizationUrl: string; completion: Promise<boolean> }
  | { status: 'failed' | 'unavailable' };

export class McpOAuth implements OAuthClientProvider {
  private grant: { [key: string]: JsonValue };
  private listener: { url: string; close(): void } | undefined;
  private cancelExpiry: (() => void) | undefined;
  private staged = false;
  private snapshot: string | undefined;
  private pending: { finish: (ok: boolean) => void; controller: AbortController } | undefined;
  private authorizationUrl: string | undefined;
  private redirect: string;
  constructor(
    private readonly source: McpSource,
    private readonly runtime: McpRuntime,
  ) {
    const stored = this.readGrant();
    this.snapshot = JSON.stringify(stored);
    this.grant = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    if (this.grant['resource'] !== source.config.url) this.grant = { resource: source.config.url! };
    this.redirect = source.config.oauth_redirect_uri ?? 'http://127.0.0.1:0/callback';
  }
  private readGrant(): JsonValue | undefined {
    try {
      return this.runtime.readGrant(this.source.name);
    } catch {
      // Explicit login can replace an unreadable grant.
      return;
    }
  }
  isCurrent(): boolean {
    return this.snapshot === JSON.stringify(this.readGrant());
  }
  private persist(): void {
    // A refresh already in flight must not restore a grant replaced or removed by the CLI.
    if (!this.isCurrent()) throw new UnauthorizedError();
    this.runtime.writeGrant(this.source.name, this.grant);
    this.snapshot = JSON.stringify(this.grant);
  }
  get redirectUrl() {
    return this.redirect;
  }
  get clientMetadata() {
    return {
      redirect_uris: [this.redirect],
      client_name: 'Open Voice Harness',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
  private save(key: string, value: unknown): void {
    this.grant[key] = JSON.parse(JSON.stringify(value)) as JsonValue;
  }
  state(): string {
    const state = this.runtime.nonce();
    this.save('state', state);
    return state;
  }
  clientInformation(): OAuthClientInformationMixed | undefined {
    const parsed = OAuthClientInformationSchema.safeParse(this.grant['client']);
    if (parsed.success) return parsed.data;
    const clientId = this.source.config.oauth_client_id;
    return clientId ? { client_id: clientId } : undefined;
  }
  saveClientInformation(value: OAuthClientInformationMixed): void {
    this.save('client', value);
    if (!this.staged) this.persist();
  }
  tokens(): OAuthTokens | undefined {
    const parsed = OAuthTokensSchema.safeParse(this.grant['tokens']);
    return parsed.success ? parsed.data : undefined;
  }
  saveTokens(value: OAuthTokens): void {
    this.save('tokens', value);
    if (!this.staged) this.persist();
  }
  saveCodeVerifier(value: string): void {
    this.save('verifier', value);
  }
  codeVerifier(): string {
    const value = this.grant['verifier'];
    if (typeof value !== 'string') throw new UnauthorizedError();
    return value;
  }
  redirectToAuthorization(url: URL): void {
    if (!this.pending) throw new UnauthorizedError();
    this.authorizationUrl = url.href;
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all') this.grant = { resource: this.source.config.url! };
    else delete this.grant[scope === 'verifier' ? 'verifier' : scope];
    if (!this.staged) this.persist();
  }
  redact(text: string): string {
    const tokens = this.tokens();
    const secrets = [tokens?.access_token, tokens?.refresh_token, this.grant['verifier']];
    const client = this.grant['client'];
    if (client && typeof client === 'object' && !Array.isArray(client))
      secrets.push(client['client_secret']);
    for (const secret of secrets)
      if (typeof secret === 'string' && secret) text = text.split(secret).join('[credential]');
    return text;
  }
  async login(signal?: AbortSignal): Promise<McpLogin> {
    signal?.throwIfAborted();
    this.close();
    this.staged = true;
    this.grant = { resource: this.source.config.url! };
    this.authorizationUrl = undefined;
    const controller = new AbortController();
    const completion = Promise.withResolvers<boolean>();
    this.pending = { finish: completion.resolve, controller };
    this.cancelExpiry = this.runtime.scheduler.after(300000, () => this.close());
    const fetchFn = this.authFetch(controller.signal);
    try {
      const serverUrl = this.source.config.url!;
      const prepareFetch = signal
        ? this.authFetch(AbortSignal.any([signal, controller.signal]))
        : fetchFn;
      const challenge = await this.challenge(serverUrl, prepareFetch);
      this.listener = this.runtime.callback(this.redirect, (code, state) =>
        this.exchange(code, state, { serverUrl, fetchFn, ...challenge }),
      );
      this.redirect = this.listener.url;
      await auth(this, {
        serverUrl,
        fetchFn: prepareFetch,
        ...challenge,
      });
      if (this.authorizationUrl)
        return {
          status: 'needs auth',
          authorizationUrl: this.authorizationUrl,
          completion: completion.promise,
        };
    } catch {
      // SDK failures can include response bodies or credential-bearing URLs.
    }
    this.close();
    return { status: 'failed' };
  }
  private async challenge(serverUrl: string, fetchFn: McpRuntime['fetch']) {
    const response = await fetchFn(serverUrl, {
      headers: { Accept: 'text/event-stream' },
      redirect: 'manual',
    });
    await response.body?.cancel();
    return response.status === 401 ? extractWWWAuthenticateParams(response) : {};
  }
  private async exchange(code: string, state: string, options: Parameters<typeof auth>[1]) {
    if (!state || state !== this.grant['state']) return false;
    if (!code) {
      this.close();
      return false;
    }
    delete this.grant['state'];
    try {
      const result = await auth(this, { ...options, authorizationCode: code });
      if (!this.pending || result !== 'AUTHORIZED') throw new UnauthorizedError();
      delete this.grant['verifier'];
      this.persist();
      this.close(true);
      return true;
    } catch {
      this.close();
      return false;
    }
  }
  private authFetch(signal: AbortSignal): McpRuntime['fetch'] {
    return (input, init, limits) =>
      this.runtime.fetch(
        input,
        { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]) },
        limits,
      );
  }
  close(ok = false): void {
    this.listener?.close();
    this.listener = undefined;
    this.cancelExpiry?.();
    this.cancelExpiry = undefined;
    this.pending?.controller.abort();
    this.pending?.finish(ok);
    this.pending = undefined;
  }
}
