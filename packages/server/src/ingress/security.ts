import { requiresLocalApi } from '@ovh/core';
import type { ConfigLayer, RuntimeConfig } from '@ovh/core/contracts';
import type { RequestIdentity } from './credentials';

export function isLoopback(host: string): boolean {
  return ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(host);
}
export function bindPolicy(config: ConfigLayer): void {
  const host = config.server?.host ?? '127.0.0.1';
  const mode = config.auth?.mode ?? 'none';
  if (mode === 'none' && !isLoopback(host))
    throw new Error('Authentication is required for a non-loopback bind');
  if (!['none', 'token', 'oidc'].includes(mode)) throw new Error('Unsupported auth mode');
  validateApiScope(config, host, mode);
  if (mode === 'oidc') validateOidc(config);
  if (config.server?.public_url) validatePublicUrl(config.server.public_url, mode);
}
function validateApiScope(config: ConfigLayer, host: string, mode: string): void {
  if (
    config.auth?.remote_oauth?.enabled &&
    (mode !== 'oidc' || config.server?.api_scope !== 'local')
  )
    throw new Error(
      'Remote OAuth requires OIDC with an HTTPS public_url and a separate local API port',
    );
  if (config.server?.api_scope === 'loopback' && requiresLocalApi({ ...config.server, host }))
    throw new Error('Public servers require a separate local API port');
  if (config.server?.api_scope === 'local' && mode === 'none')
    throw new Error('Authentication is required for local API scope (bearer token)');
}
function validateOidc(config: ConfigLayer): void {
  if (!config.auth?.oidc) throw new Error('OIDC configuration required');
  if (!config.server?.public_url || new URL(config.server.public_url).protocol !== 'https:')
    throw new Error('OIDC requires an HTTPS public_url');
}
function validatePublicUrl(value: string, mode: string): void {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('public_url must be an origin');
  if (mode === 'none' && !isLoopback(url.hostname))
    throw new Error('Authentication is required for a public URL');
  if (!isLoopback(url.hostname) && url.protocol !== 'https:')
    throw new Error('Public URLs require HTTPS');
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid public URL protocol');
}
export function allowedOrigins(host: string, port: number, publicUrl?: string): Set<string> {
  const hostname = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const origins = new Set([`http://${hostname}:${port}`]);
  if (isLoopback(host)) {
    for (const local of ['127.0.0.1', '[::1]', 'localhost']) origins.add(`http://${local}:${port}`);
  }
  if (publicUrl) origins.add(new URL(publicUrl).origin);
  return origins;
}
export function checkWebBoundary(request: Request, origins: Set<string>): boolean {
  const host = request.headers.get('host');
  if (!host || ![...origins].some((origin) => new URL(origin).host === host.toLowerCase()))
    return false;
  const origin = request.headers.get('origin');
  return origin === null || origins.has(origin);
}

export function localOperatorRequest(
  request: Request,
  server: RuntimeConfig['server'],
  peer: string | undefined,
  identity: RequestIdentity['kind'],
): boolean {
  if (identity !== 'local' || server.public_url) return false;
  const loopback = directLoopbackOrigin(request, server, peer);
  const origin = request.headers.get('origin');
  return loopback !== undefined && (origin === null || origin === loopback);
}

export function directLoopbackOrigin(
  request: Request,
  { host, port }: Pick<RuntimeConfig['server'], 'host' | 'port'>,
  peer: string | undefined,
): string | undefined {
  if (
    !isLoopback(host) ||
    !directLoopbackPeer(request, peer) ||
    !checkWebBoundary(request, allowedOrigins(host, port))
  )
    return;
  return `http://${request.headers.get('host')!.toLowerCase()}`;
}

export function directLoopbackPeer(request: Request, peer: string | undefined): boolean {
  return (
    peer !== undefined &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer) &&
    ![...request.headers.keys()].some(
      (name) => name === 'forwarded' || name.startsWith('x-forwarded-'),
    )
  );
}
