import {
  auth,
  extractWWWAuthenticateParams,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  OAuthClientInformationFullSchema,
  OAuthTokensSchema,
  OAuthClientInformationSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidScopeError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  OAuthTokens,
  OAuthClientInformationMixed,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { JsonValue, McpRuntime, McpSource } from '@ovh/core/contracts';

type AuthOptions = Parameters<typeof auth>[1];
type Grant = { [key: string]: JsonValue };
const refreshLockWaitMs = 30000;
export type McpLogin =
  | {
      status: 'needs auth';
      authorizationUrl: string;
      completion: Promise<boolean>;
      acceptRedirect(this: void, url: string): Promise<boolean>;
    }
  | { status: 'failed' | 'unavailable' };

export class McpOAuth implements OAuthClientProvider {
  private grant: Grant = {};
  private snapshot: string | undefined;
  private listener: { url: string; close(): void } | undefined;
  private cancelExpiry: (() => void) | undefined;
  private pending: { finish: (ok: boolean) => void; controller: AbortController } | undefined;
  private authorizationUrl: string | undefined;
  private discovered: OAuthDiscoveryState | undefined;
  private redirect: string;
  private staged = false;

  constructor(
    private readonly source: McpSource,
    private readonly runtime: McpRuntime,
  ) {
    this.redirect = source.config.oauth_redirect_uri ?? 'http://127.0.0.1:0/callback';
    this.load();
  }
  private readGrant(): JsonValue | undefined {
    try {
      return this.runtime.readGrant(this.source.name);
    } catch {
      // Explicit login can replace an unreadable grant.
      return;
    }
  }
  private load(): void {
    const stored = this.readGrant();
    this.snapshot = JSON.stringify(stored);
    this.grant =
      stored &&
      typeof stored === 'object' &&
      !Array.isArray(stored) &&
      stored['resource'] === this.source.config.url
        ? structuredClone(stored)
        : { resource: this.source.config.url! };
  }
  isCurrent(): boolean {
    return this.snapshot === JSON.stringify(this.readGrant());
  }
  private persist(grant: Grant): void {
    this.runtime.writeGrant(this.source.name, grant);
    this.snapshot = JSON.stringify(grant);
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
  state(): string {
    const state = this.runtime.nonce();
    this.grant['state'] = state;
    return state;
  }
  clientInformation(): OAuthClientInformationMixed | undefined {
    const clientId = this.source.config.oauth_client_id;
    const parsed = OAuthClientInformationSchema.safeParse(this.grant['client']);
    if (parsed.success && (!clientId || clientId === parsed.data.client_id)) return parsed.data;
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
    delete this.grant['expiresAt'];
    if (value.expires_in !== undefined)
      this.grant['expiresAt'] = this.runtime.now() + value.expires_in * 1000;
    this.save('tokens', value);
  }
  taskAccount(): JsonValue | undefined {
    if (this.tokens()) return this.grant['accountId'] ?? 'existing';
  }
  grantStatus() {
    const expiresAt = this.grant['expiresAt'];
    return {
      signedIn: this.tokens() !== undefined,
      ...(typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? { expiresAt } : {}),
    };
  }
  private save(key: string, value: unknown): void {
    this.grant[key] = JSON.parse(JSON.stringify(value)) as JsonValue;
    if (!this.staged) this.persist(this.grant);
  }
  saveCodeVerifier(value: string): void {
    this.grant['verifier'] = value;
  }
  codeVerifier(): string {
    const value = this.grant['verifier'];
    if (typeof value !== 'string') throw new UnauthorizedError();
    return value;
  }
  redirectToAuthorization(url: URL): void {
    if (!this.pending || !['http:', 'https:'].includes(url.protocol)) throw new UnauthorizedError();
    this.authorizationUrl = url.href;
  }
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovered;
  }
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovered = state;
  }
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all') this.grant = { resource: this.source.config.url! };
    else delete this.grant[scope];
    if (scope === 'all' || scope === 'discovery') this.discovered = undefined;
    if (!this.staged) this.persist(this.grant);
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

  /** Let the SDK handle the OAuth exchange, under the same lock as CLI writes. */
  fetch: McpRuntime['fetch'] = async (input, init, limits) => {
    const sent = this.tokens();
    if (!sent) return this.runtime.fetch(input, init, limits);
    const send = (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${token}`);
      return this.runtime.fetch(input, { ...init, headers }, limits);
    };
    const response = await send(sent.access_token);
    const challenge = extractWWWAuthenticateParams(response);
    if (
      response.status !== 401 &&
      !(response.status === 403 && challenge.error === 'insufficient_scope')
    )
      return response;
    await response.body?.cancel();
    const signal = init?.signal ?? AbortSignal.timeout(refreshLockWaitMs);
    const token = await this.runtime.withGrantLock(
      this.source.name,
      signal,
      () =>
        this.refresh(sent, {
          serverUrl: this.source.config.url!,
          // The provider may already have replaced the refresh token. An abandoned request must not
          // discard the answer, or the next refresh uses a spent token and ends the sign-in.
          fetchFn: this.authFetch(AbortSignal.timeout(refreshLockWaitMs)),
          ...challenge,
        }),
      refreshLockWaitMs,
    );
    return send(token);
  };

  private async refresh(sent: OAuthTokens, options: AuthOptions): Promise<string> {
    const client = this.clientInformation()?.client_id;
    const previous = this.grant;
    const snapshot = this.snapshot;
    this.load();
    const latest = this.tokens();
    if (
      !latest ||
      this.clientInformation()?.client_id !== client ||
      previous['accountId'] !== this.grant['accountId']
    ) {
      this.grant = previous;
      this.snapshot = snapshot;
      throw new UnauthorizedError();
    }
    if (latest.access_token !== sent.access_token || latest.refresh_token !== sent.refresh_token)
      return latest.access_token;
    if (!latest.refresh_token) throw new UnauthorizedError();
    try {
      if ((await auth(this, options)) !== 'AUTHORIZED') throw new UnauthorizedError();
    } catch (error) {
      // The SDK asks for a new sign-in after any failed refresh, but drops the tokens only when
      // the provider rejected them. Kept tokens mean that the refresh can be tried again.
      if (error instanceof UnauthorizedError && this.tokens()?.refresh_token)
        throw new Error('OAuth refresh failed for now', { cause: error });
      throw error;
    }
    return this.tokens()!.access_token;
  }

  async login(signal?: AbortSignal, browserRedirect?: string, waitMs?: number): Promise<McpLogin> {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const completion = Promise.withResolvers<boolean>();
    this.pending = { finish: completion.resolve, controller };
    this.staged = true;
    this.cancelExpiry = this.runtime.scheduler.after(300000, () => this.close());
    const prepare = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      const receive = await this.runtime.withGrantLock(
        this.source.name,
        prepare,
        () => this.prepareLogin(prepare, controller.signal, browserRedirect),
        waitMs,
      );
      return {
        status: 'needs auth',
        authorizationUrl: this.authorizationUrl!,
        completion: completion.promise,
        acceptRedirect: (url) => this.acceptRedirect(url, receive),
      };
    } catch {
      this.close();
      return { status: 'failed' };
    }
  }

  private async prepareLogin(
    prepare: AbortSignal,
    callback: AbortSignal,
    browserRedirect?: string,
  ) {
    this.load();
    const stored = { ...this.grant };
    delete this.grant['tokens'];
    if (!stored['tokens']) delete this.grant['client'];
    const serverUrl = this.source.config.url!;
    const challenge = await this.challenge(serverUrl, this.authFetch(prepare));
    const options = { serverUrl, fetchFn: this.authFetch(callback), ...challenge };
    let expectedClient = stored['client'];
    const receive = (code: string, state: string) =>
      this.exchange(code, state, options, callback, expectedClient);
    this.selectRedirect(stored, receive, browserRedirect);
    await this.authorize({ ...options, fetchFn: this.authFetch(prepare) });
    prepare.throwIfAborted();
    if (!stored['tokens']) {
      expectedClient = this.grant['client']!;
      this.persist({
        resource: serverUrl,
        client: expectedClient,
        redirect: this.redirect,
        ...(browserRedirect ? { browser: true } : {}),
      });
    }
    return receive;
  }

  private selectRedirect(
    stored: Grant,
    receive: (code: string, state: string) => Promise<boolean>,
    browserRedirect?: string,
  ): void {
    const registered = stored['tokens'] ? this.registeredRedirect() : undefined;
    if (browserRedirect) {
      if (registered !== browserRedirect) delete this.grant['client'];
      this.grant['browser'] = true;
      this.redirect = browserRedirect;
      return;
    }
    if (stored['browser'] === true) delete this.grant['client'];
    delete this.grant['browser'];
    this.listener = this.bindCallback(stored['browser'] === true ? undefined : registered, receive);
    this.redirect = this.listener.url;
  }

  private bindCallback(
    registered: string | undefined,
    receive: (code: string, state: string) => Promise<boolean>,
  ) {
    const configured = this.source.config.oauth_redirect_uri;
    if (configured && registered && configured !== registered) delete this.grant['client'];
    try {
      return this.runtime.callback(
        configured ?? registered ?? this.redirect,
        receive,
        this.source.name,
      );
    } catch (error) {
      if (configured || !registered || (error as { code?: string }).code !== 'EADDRINUSE')
        throw error;
      delete this.grant['client'];
      return this.runtime.callback(this.redirect, receive, this.source.name);
    }
  }

  private registeredRedirect(): string | undefined {
    const saved = this.grant['redirect'];
    if (typeof saved === 'string') return saved;
    const client = OAuthClientInformationFullSchema.safeParse(this.grant['client']);
    return client.success ? client.data.redirect_uris[0] : undefined;
  }

  private async authorize(options: AuthOptions): Promise<void> {
    try {
      await auth(this, options);
    } catch (error) {
      if (!(error instanceof InvalidScopeError)) throw error;
      const discovery = this.discovered;
      if (discovery?.resourceMetadata)
        this.discovered = {
          ...discovery,
          resourceMetadata: { ...discovery.resourceMetadata, scopes_supported: [] },
        };
      const retry = { ...options };
      delete retry.scope;
      await auth(this, retry);
    }
  }

  private async challenge(serverUrl: string, fetchFn: McpRuntime['fetch']) {
    const response = await fetchFn(serverUrl, {
      headers: { Accept: 'text/event-stream' },
      redirect: 'manual',
    });
    await response.body?.cancel();
    return response.status === 401 ? extractWWWAuthenticateParams(response) : {};
  }

  private async exchange(
    code: string,
    state: string,
    options: AuthOptions,
    signal: AbortSignal,
    expectedClient: JsonValue | undefined,
  ) {
    if (!state || state !== this.grant['state']) return false;
    delete this.grant['state'];
    try {
      if (!code) throw new UnauthorizedError();
      await this.runtime.withGrantLock(this.source.name, signal, async () => {
        const current = this.readGrant();
        if (
          !current ||
          typeof current !== 'object' ||
          Array.isArray(current) ||
          current['resource'] !== this.source.config.url ||
          JSON.stringify(current['client']) !== JSON.stringify(expectedClient)
        )
          throw new UnauthorizedError();
        if ((await auth(this, { ...options, authorizationCode: code })) !== 'AUTHORIZED')
          throw new UnauthorizedError();
        signal.throwIfAborted();
        delete this.grant['verifier'];
        this.persist({ ...this.grant, redirect: this.redirect, accountId: this.runtime.nonce() });
      });
      this.close(true);
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  private acceptRedirect(
    value: string,
    receive: (code: string, state: string) => Promise<boolean>,
  ) {
    const actual = URL.parse(value);
    const bound = new URL(this.redirect);
    if (actual?.origin !== bound.origin || actual.pathname !== bound.pathname)
      return Promise.resolve(false);
    return receive(actual.searchParams.get('code') ?? '', actual.searchParams.get('state') ?? '');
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
