import * as client from 'openid-client';
import type { OidcConfig } from '@ovh/core/contracts';
import { environment, newToken } from './runtime';

interface Transaction {
  state: string;
  nonce: string;
  verifier: string;
}
function localHttp(url: URL): boolean {
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
function secureEndpoint(value: string): void {
  const url = new URL(value);
  if ((url.protocol !== 'https:' && !localHttp(url)) || url.username || url.password)
    throw new Error('OIDC endpoints require HTTPS except on loopback');
}
export function oidcProtocol(settings: OidcConfig) {
  secureEndpoint(settings.issuer);
  const secret = settings.client_secret_env ? environment(settings.client_secret_env) : undefined;
  if (settings.client_secret_env && !secret)
    throw new Error('Configured OIDC client secret environment variable is missing');
  let configuration: Promise<client.Configuration> | undefined;
  function discover(): Promise<client.Configuration> {
    configuration ??= client
      .discovery(
        new URL(settings.issuer),
        settings.client_id,
        { id_token_signed_response_alg: 'RS256' },
        secret ? client.ClientSecretPost(secret) : client.None(),
        { execute: [client.allowInsecureRequests, client.enableNonRepudiationChecks], timeout: 10 },
      )
      .then((config) => {
        const metadata = config.serverMetadata();
        if (!metadata.id_token_signing_alg_values_supported?.includes('RS256'))
          throw new Error('OIDC provider must support RS256');
        for (const endpoint of [
          metadata.authorization_endpoint,
          metadata.token_endpoint,
          metadata.jwks_uri,
        ]) {
          if (!endpoint)
            throw new Error('OIDC discovery requires authorization, token and JWKS endpoints');
          secureEndpoint(endpoint);
        }
        return config;
      })
      .catch(() => {
        configuration = undefined;
        throw new Error('OIDC discovery failed');
      });
    return configuration;
  }
  return {
    random: newToken,
    now: () => Date.now(),
    after(ms: number, work: () => void) {
      const timer = setTimeout(work, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    async begin(redirectUri: string) {
      const config = await discover();
      const transaction: Transaction = {
        state: client.randomState(),
        nonce: client.randomNonce(),
        verifier: client.randomPKCECodeVerifier(),
      };
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: redirectUri,
        scope: settings.allowed_users.some((user) => user.claim === 'email')
          ? 'openid email'
          : 'openid',
        response_type: 'code',
        code_challenge_method: 'S256',
        code_challenge: await client.calculatePKCECodeChallenge(transaction.verifier),
        state: transaction.state,
        nonce: transaction.nonce,
      });
      return { transaction, url: url.href };
    },
    async complete(url: URL, transaction: Transaction): Promise<Record<string, unknown>> {
      // A fresh verifier cache per login accepts newly rotated keys immediately.
      const config = verifier((await discover()).serverMetadata(), settings, secret);
      const tokens = await client.authorizationCodeGrant(config, url, {
        pkceCodeVerifier: transaction.verifier,
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true,
      });
      return tokens.claims()!;
    },
  };
}

function verifier(
  metadata: client.ServerMetadata,
  settings: OidcConfig,
  secret: string | undefined,
) {
  const config = new client.Configuration(
    { ...metadata },
    settings.client_id,
    { id_token_signed_response_alg: 'RS256' },
    secret ? client.ClientSecretPost(secret) : client.None(),
  );
  config.timeout = 10;
  client.allowInsecureRequests(config);
  client.enableNonRepudiationChecks(config);
  return config;
}
