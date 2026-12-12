import { allowedOrigins } from '../ingress/security';
import type { Tokens, BrowserSessions } from '@ovh/core';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { oidcProtocol } from '../platform/oidc';
import { BrowserAuth } from '../ingress/browser-auth';
import { webAsset } from '../platform/assets';

export function browserAssets(
  browserAuth: BrowserAuth | undefined,
  custom?: (request: Request) => Response | undefined,
) {
  return async (request: Request) => {
    const response = custom?.(request) ?? (await webAsset(request));
    if (browserAuth && response) response.headers.set('Cache-Control', 'no-store');
    return response;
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
