import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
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

export class McpOAuth implements OAuthClientProvider {
  private grant: { [key: string]: JsonValue };
  private listener: { url: string; close(): void } | undefined;
  private cancelExpiry: (() => void) | undefined;
  private interactive = false;
  private authorizationUrl: string | undefined;
  private redirect: string;
  constructor(
    private readonly source: McpSource,
    private readonly runtime: McpRuntime,
  ) {
    let stored: JsonValue | undefined;
    try {
      stored = runtime.readGrant(source.name);
    } catch {
      /* Explicit login can replace an unreadable grant. */
    }
    this.grant = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    // Bind grants to the resource, so changing a same-name server cannot reuse its tokens.
    if (this.grant['resource'] !== source.config.url) this.grant = { resource: source.config.url! };
    this.redirect = source.config.oauth_redirect_uri ?? 'http://127.0.0.1:0/callback';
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
    this.runtime.writeGrant(this.source.name, this.grant);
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
  }
  tokens(): OAuthTokens | undefined {
    const parsed = OAuthTokensSchema.safeParse(this.grant['tokens']);
    return parsed.success ? parsed.data : undefined;
  }
  saveTokens(value: OAuthTokens): void {
    this.save('tokens', value);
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
    if (!this.interactive) throw new UnauthorizedError();
    this.authorizationUrl = url.href;
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all') this.grant = { resource: this.source.config.url! };
    else delete this.grant[scope === 'verifier' ? 'verifier' : scope];
    this.runtime.writeGrant(this.source.name, this.grant);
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
  async login(signal?: AbortSignal): Promise<JsonValue> {
    signal?.throwIfAborted();
    const fetchFn = this.authFetch(signal);
    this.close();
    this.authorizationUrl = undefined;
    this.listener = this.runtime.callback(this.redirect, async (code, state) => {
      if (!code || !state || state !== this.grant['state']) return false;
      try {
        await auth(this, {
          serverUrl: this.source.config.url!,
          authorizationCode: code,
          fetchFn,
        });
        delete this.grant['state'];
        this.invalidateCredentials('verifier');
        this.close();
        return true;
      } catch {
        this.close();
        return false;
      }
    });
    this.redirect = this.listener.url;
    this.interactive = true;
    this.cancelExpiry = this.runtime.scheduler.after(300000, () => this.close());
    try {
      const status = await auth(this, {
        serverUrl: this.source.config.url!,
        fetchFn,
      });
      if (status === 'AUTHORIZED') {
        this.close();
        return { status: 'authorized' };
      }
      return { status: 'needs auth', authorizationUrl: this.authorizationUrl ?? null };
    } catch {
      this.close();
      return { status: 'needs auth' };
    }
  }
  private authFetch(signal?: AbortSignal): McpRuntime['fetch'] {
    if (!signal) return this.runtime.fetch;
    return (input, init, limits) =>
      this.runtime.fetch(
        input,
        { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]) },
        limits,
      );
  }
  close(): void {
    this.listener?.close();
    this.listener = undefined;
    this.cancelExpiry?.();
    this.cancelExpiry = undefined;
    this.interactive = false;
  }
}
