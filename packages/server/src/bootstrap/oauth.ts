import type { DatabasePort, RuntimeConfig } from '@ovh/core/contracts';
import type { BrowserAuth } from '../ingress/browser-auth';
import { oauthLimit } from '../ingress/oauth-limit';
import { oauthConsent } from '../ingress/oauth-consent';
import { oauthHttp } from '../platform/oauth/http';
import { authorizationScope, HarnessOAuthProvider } from '../platform/oauth/provider';
import { oauthRedirects } from '../platform/oauth/redirects';
import { OAuthStore } from '../platform/oauth/store';
import { newToken } from '../platform/runtime';

export function remoteOAuth(
  config: RuntimeConfig,
  browser: BrowserAuth | undefined,
  db: DatabasePort,
) {
  const settings = config.auth.remote_oauth;
  if (!settings?.enabled) return;
  if (
    !browser ||
    !config.auth.oidc ||
    !config.server.public_url ||
    !settings.encryption_key_env ||
    !settings.redirect_uris?.length
  )
    throw new Error(
      'Remote OAuth requires OIDC, a public URL, callback URLs and an encryption key',
    );
  const issuer = new URL(config.server.public_url);
  const redirects = oauthRedirects(settings.redirect_uris);
  const store = new OAuthStore(
    db,
    settings.encryption_key_env,
    () => Math.floor(Date.now() / 1000),
    settings,
  );
  const limit = oauthLimit(settings, Date.now);
  const consent = oauthConsent(
    browser,
    { origin: issuer.origin, random: newToken, now: Date.now },
    ({ input, identity, allowed }) => tokens.complete(input, identity, allowed),
  );
  const tokens = new HarnessOAuthProvider(
    store,
    { issuer, oidc: config.auth.oidc, settings },
    redirects,
    (input) => consent.begin(input),
  );
  const http = oauthHttp(
    {
      provider: tokens,
      issuerUrl: issuer,
      resourceServerUrl: tokens.resource,
      resourceName: 'Open Voice Harness',
      scopesSupported: [authorizationScope],
      authorizationOptions: { rateLimit: false },
      clientRegistrationOptions: {
        rateLimit: false,
        clientSecretExpirySeconds: settings.client_secret_seconds ?? 0,
      },
      revocationOptions: { rateLimit: false },
      tokenOptions: { rateLimit: false },
    },
    store,
    redirects,
  );
  const stopCleanup = store.startCleanup();
  return {
    challenge: (invalid: boolean) => http.challenge(invalid),
    credential: (token: string) => tokens.credential(token),
    clients: () => tokens.clients(),
    async route(request: Request) {
      const path = new URL(request.url).pathname;
      return path === '/oauth/consent' || path === '/oauth/login'
        ? consent.route(request)
        : (limit(path) ?? http.route(request));
    },
    close() {
      stopCleanup();
      consent.close();
      tokens.close();
      http.close();
    },
  };
}
