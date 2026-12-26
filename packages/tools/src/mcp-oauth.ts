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
  OAuthTokensSchema,
  OAuthClientInformationSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidScopeError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  OAuthTokens,
  OAuthClientInformationMixed,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { JsonValue, McpRuntime, McpSource } from '@ovh/core/contracts';
import { McpRenewal } from './mcp-renewal';
import { selectRedirect } from './mcp-redirect';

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

/** Another writer used the same refresh token first and has stored its successor. */
class RenewedElsewhere extends Error {}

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
  private readonly renewal: McpRenewal;
  /** Still accepted by the server after an early renewal, so it stays redacted. */
  private retired: string | undefined;

  constructor(
    private readonly source: McpSource,
    private readonly runtime: McpRuntime,
  ) {
    this.redirect = source.config.oauth_redirect_uri ?? 'http://127.0.0.1:0/callback';
    this.renewal = new McpRenewal(() => runtime.now());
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
    // The loser of two renewals is refused. It must not delete the sign-in that the winner stored.
    if (scope === 'tokens' && this.renewedElsewhere()) throw new RenewedElsewhere();
    if (scope === 'all') this.grant = { resource: this.source.config.url! };
    else delete this.grant[scope];
    if (scope === 'all' || scope === 'discovery') this.discovered = undefined;
    if (!this.staged) this.persist(this.grant);
  }
  private renewedElsewhere(): boolean {
    const stored = this.readGrant();
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return false;
    const parsed = OAuthTokensSchema.safeParse(stored['tokens']);
    const own = this.tokens()?.refresh_token;
    const newer = parsed.success ? parsed.data.refresh_token : undefined;
    return own !== undefined && newer !== undefined && newer !== own;
  }
  redact(text: string): string {
    const tokens = this.tokens();
    const secrets = [tokens?.access_token, tokens?.refresh_token, this.grant['verifier']];
    secrets.push(this.retired);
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
    // Only a message to the server counts as use. A reconnecting event stream does not.
    if (init?.method === 'POST') this.renewEarly(sent);
    const response = await send(sent.access_token);
    const challenge = extractWWWAuthenticateParams(response);
    if (
      response.status !== 401 &&
      !(response.status === 403 && challenge.error === 'insufficient_scope')
    )
      return response;
    await response.body?.cancel();
    const signal = init?.signal ?? AbortSignal.timeout(refreshLockWaitMs);
    return send(await this.renew(sent, signal, () => Promise.resolve(challenge)));
  };

  private renewEarly(sent: OAuthTokens): void {
    const expiresAt = this.grant['expiresAt'];
    if (!sent.refresh_token || !sent.expires_in || typeof expiresAt !== 'number') return;
    this.renewal.start(expiresAt, sent.expires_in * 1000, async () => {
      this.retired = sent.access_token;
      const signal = AbortSignal.timeout(refreshLockWaitMs);
      // Asked like a sign-in, so that discovery finds the same provider as after a refusal.
      await this.renew(sent, signal, () =>
        this.challenge(this.source.config.url!, this.authFetch(signal)),
      );
    });
  }

  private renew(
    sent: OAuthTokens,
    signal: AbortSignal,
    challenge: () => Promise<Partial<AuthOptions>>,
  ): Promise<string> {
    return this.runtime.withGrantLock(
      this.source.name,
      signal,
      async () =>
        this.refresh(sent, {
          ...(await challenge()),
          serverUrl: this.source.config.url!,
          // The provider may already have replaced the refresh token. An abandoned request must not
          // discard the answer, or the next refresh uses a spent token and ends the sign-in.
          fetchFn: this.authFetch(AbortSignal.timeout(refreshLockWaitMs)),
        }),
      refreshLockWaitMs,
    );
  }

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
      if (error instanceof RenewedElsewhere) return this.refresh(sent, options);
      // Discovery during an outage can guess the wrong provider. The next attempt asks again.
      this.discovered = undefined;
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
    const selected = selectRedirect({
      source: this.source,
      runtime: this.runtime,
      grant: this.grant,
      stored,
      fallback: this.redirect,
      receive,
      browserRedirect,
    });
    this.redirect = selected.redirect;
    this.listener = selected.listener;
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
