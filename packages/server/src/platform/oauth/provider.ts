import type { OAuthClientAccess, OidcConfig, RemoteOAuthConfig } from '@ovh/core/contracts';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
  ServerError,
  TemporarilyUnavailableError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { type Grant, type OAuthStore } from './store';
import type { oauthRedirects } from './redirects';

export interface OAuthInteraction {
  clientId: string;
  clientName?: string;
  redirectUri: string;
  state?: string;
  challenge: string;
  resource: string;
  refresh: boolean;
  submit: boolean;
}

export const authorizationScope = 'ovh';

function checkedClient(
  client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>,
  redirects: ReturnType<typeof oauthRedirects>,
): OAuthClientInformationFull {
  // The registration handler generates this ID before calling the store.
  if (!('client_id' in client) || typeof client.client_id !== 'string')
    throw new ServerError('OAuth client ID was not generated');
  const grantTypes = client.grant_types ?? ['authorization_code'];
  const responseTypes = client.response_types ?? ['code'];
  const method = client.token_endpoint_auth_method ?? 'client_secret_post';
  if (!['none', 'client_secret_post'].includes(method))
    throw new InvalidClientMetadataError('Unsupported token endpoint authentication method');
  if (
    !grantTypes.includes('authorization_code') ||
    grantTypes.some((type) => type !== 'authorization_code' && type !== 'refresh_token') ||
    responseTypes.length !== 1 ||
    responseTypes[0] !== 'code' ||
    (client.scope !== undefined && client.scope !== authorizationScope)
  )
    throw new InvalidClientMetadataError('Unsupported grant, response type, or scope');
  if (
    !client.redirect_uris.length ||
    !client.redirect_uris.every((uri) => redirects.registration(uri))
  )
    throw new InvalidClientMetadataError('Client callback is not allowed');
  return {
    ...client,
    client_id: client.client_id,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: method,
  };
}

function scope(scopes?: string[]): void {
  if (scopes?.some((value) => value !== authorizationScope))
    throw new InvalidScopeError('Unsupported OAuth scope');
}

type FlowStart = (
  interaction: OAuthInteraction,
) => { location: string; cookie: string } | undefined;

export class HarnessOAuthProvider implements OAuthServerProvider {
  readonly resource: URL;
  readonly clientsStore: OAuthServerProvider['clientsStore'];
  private readonly context: string;
  private readonly watchers = new Map<string, Set<() => void>>();

  constructor(
    private readonly store: OAuthStore,
    private readonly options: { issuer: URL; oidc: OidcConfig; settings: RemoteOAuthConfig },
    redirects: ReturnType<typeof oauthRedirects>,
    private readonly begin: FlowStart,
  ) {
    this.resource = new URL('/mcp', options.issuer);
    this.context = JSON.stringify([options.oidc.issuer, options.oidc.client_id]);
    this.clientsStore = {
      getClient: (id) => store.client(id),
      registerClient: (client) => store.register(checkedClient(client, redirects)),
    };
  }
  authorize(
    client: OAuthClientInformationFull,
    parameters: AuthorizationParams,
    response: Parameters<OAuthServerProvider['authorize']>[2],
  ): Promise<void> {
    const flow = this.begin(this.interaction(client, parameters));
    if (!flow) throw new TemporarilyUnavailableError('Too many pending authorizations');
    response.setHeader('Set-Cookie', flow.cookie);
    response.redirect(303, flow.location);
    return Promise.resolve();
  }
  challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    return Promise.resolve(this.store.code(client.client_id, code).challenge);
  }
  exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirectUri?: string,
    requested?: URL,
  ) {
    const updated = this.store.exchangeCode(
      client.client_id,
      code,
      redirectUri,
      this.audience(requested),
      (grant) => this.allowed(grant),
    );
    if ('revoked' in updated) {
      this.revoke(updated.revoked);
      throw new InvalidGrantError('Reused authorization code');
    }
    return Promise.resolve(updated.tokens);
  }
  exchangeRefreshToken(
    client: OAuthClientInformationFull,
    token: string,
    scopes?: string[],
    requested?: URL,
  ) {
    scope(scopes);
    const updated = this.store.rotate(client.client_id, token, this.audience(requested), (grant) =>
      this.allowed(grant),
    );
    if ('revoked' in updated) {
      this.revoke(updated.revoked);
      throw new InvalidGrantError('Reused refresh token');
    }
    this.revoke(updated.replaced);
    return Promise.resolve(updated.tokens);
  }
  verifyAccessToken(token: string) {
    const grant = this.access(token);
    if (!grant) throw new InvalidTokenError('Invalid or expired OAuth access token');
    return Promise.resolve({
      token,
      clientId: grant.clientId,
      scopes: [authorizationScope],
      expiresAt: grant.expires,
      resource: this.resource,
    });
  }
  revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    const family = this.store.revoke(client.client_id, request.token);
    if (family) this.revoke(family);
    return Promise.resolve();
  }
  clients(): OAuthClientAccess[] {
    const ids = new Set(
      this.store
        .activeGrants()
        .filter((grant) => this.allowed(grant))
        .map(({ clientId }) => clientId),
    );
    const clients: OAuthClientAccess[] = [];
    for (const id of [...ids].sort()) {
      const client = this.store.client(id);
      if (!client) continue;
      const name = client.client_name;
      clients.push({ id, ...(name ? { name } : {}), submit: this.canSubmit(id) });
    }
    return clients;
  }
  credential(token: string) {
    const grant = this.access(token);
    if (!grant) return;
    const sender = `oauth:${grant.clientId}`;
    const displayName = this.store.client(grant.clientId)?.client_name?.trim();
    return {
      kind: 'oauth-client' as const,
      sender,
      ...(displayName && { displayName }),
      owner: sender,
      submit: this.canSubmit(grant.clientId),
      remote: true as const,
      valid: () => Boolean(this.access(token)),
      watch: (expired: () => void) => this.watch(token, grant, expired),
    };
  }
  complete(input: OAuthInteraction, identity: Grant['identity'], allowedByUser: boolean): URL {
    const callback = new URL(input.redirectUri);
    callback.searchParams.set('iss', this.options.issuer.href);
    if (input.state !== undefined) callback.searchParams.set('state', input.state);
    if (!allowedByUser) {
      callback.searchParams.set('error', 'access_denied');
      return callback;
    }
    try {
      const { clientId, resource, refresh, redirectUri, challenge } = input;
      const code = this.store.issueCode({
        clientId,
        resource,
        refresh,
        redirectUri,
        challenge,
        identity,
      });
      callback.searchParams.set('code', code);
    } catch (error) {
      const name =
        error instanceof TemporarilyUnavailableError ? 'temporarily_unavailable' : 'server_error';
      callback.searchParams.set('error', name);
    }
    return callback;
  }
  close(): void {
    for (const family of this.watchers.keys()) this.revoke(family);
  }
  private canSubmit(id: string): boolean {
    return this.options.settings.agent_submit_clients?.includes(id) ?? false;
  }
  private allowed(grant: Grant): boolean {
    const { identity } = grant;
    return (
      grant.resource === this.resource.href &&
      identity.context === this.context &&
      this.options.oidc.allowed_users.some(
        (user) => user.claim === identity.claim && user.value === identity.value,
      )
    );
  }
  private audience(requested?: URL): string {
    if (requested && requested.href !== this.resource.href)
      throw new InvalidTargetError('OAuth resource must be the configured MCP endpoint');
    return this.resource.href;
  }
  private access(token: string) {
    const grant = this.store.access(token);
    return grant && this.allowed(grant) ? grant : undefined;
  }
  private revoke(family: string): void {
    for (const expired of this.watchers.get(family) ?? []) expired();
    this.watchers.delete(family);
  }
  private watch(token: string, grant: { id: string; expires: number }, expired: () => void) {
    const key = grant.id;
    const entries = this.watchers.get(key) ?? new Set();
    this.watchers.set(key, entries);
    const stop = () => {
      cancel();
      expired();
    };
    const timer = setTimeout(stop, Math.max(0, grant.expires * 1000 - Date.now()));
    timer.unref();
    const cancel = () => {
      clearTimeout(timer);
      entries.delete(stop);
      if (!entries.size) this.watchers.delete(key);
    };
    entries.add(stop);
    if (!this.access(token)) stop();
    return cancel;
  }
  private interaction(
    client: OAuthClientInformationFull,
    parameters: AuthorizationParams,
  ): OAuthInteraction {
    const { codeChallenge, redirectUri, scopes, state } = parameters;
    if (!/^[\w-]{43}$/.test(codeChallenge))
      throw new InvalidRequestError('Invalid S256 code challenge');
    scope(scopes);
    return {
      clientId: client.client_id,
      ...(client.client_name ? { clientName: client.client_name } : {}),
      redirectUri,
      challenge: codeChallenge,
      resource: this.audience(parameters.resource),
      ...(state !== undefined ? { state } : {}),
      refresh: client.grant_types?.includes('refresh_token') ?? false,
      submit: this.canSubmit(client.client_id),
    };
  }
}
