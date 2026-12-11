import { allowedOrigins } from '../ingress/security';
import type { Tokens, BrowserSessions } from '@ovh/core';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { oidcProtocol } from '../platform/oidc';
import { BrowserAuth } from '../ingress/browser-auth';
import { webAsset } from '../platform/assets';

export function browserAssets(browserAuth: BrowserAuth | undefined) {
  return async (request: Request) => {
    const response = await webAsset(request);
    if (!browserAuth || !response) return response;
    response.headers.set('Cache-Control', 'no-store');
    if (!['/', '/index.html'].includes(new URL(request.url).pathname)) return response;
    return new Response(
      (await response.text()).replace(
        '</main>',
        '<p><a href="/auth/session">Manage sign-in</a></p></main>',
      ),
      {
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), 'Cache-Control': 'no-store' },
      },
    );
  };
}
export function browserWatch(browserAuth: BrowserAuth | undefined, tokens: Tokens) {
  if (!browserAuth) return {};
  return {
    watch(request: Request, expired: () => void) {
      const header = request.headers.get('authorization');
      return header?.startsWith('Bearer ') && tokens.sender(header.slice(7))
        ? () => {}
        : browserAuth.watch(request, expired);
    },
  };
}

export function browserLogin(config: RuntimeConfig) {
  const settings = config.auth.mode === 'oidc' ? config.auth.oidc : undefined;
  const protocol = settings ? oidcProtocol(settings) : undefined;
  return (sessions: BrowserSessions) =>
    settings && protocol
      ? new BrowserAuth(settings, new URL(config.server.public_url!).origin, protocol, sessions)
      : undefined;
}

export function browserOrigins(config: RuntimeConfig, port: number): Set<string> {
  return config.auth.mode === 'oidc'
    ? new Set([new URL(config.server.public_url!).origin])
    : allowedOrigins(config.server.host, port, config.server.public_url);
}
