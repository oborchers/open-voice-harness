import type { EffectiveConfig } from '@ovh/core/contracts';
import { api, authorizeAudio } from '../ingress/api';
import type { ApiOptions } from '../ingress/api';
import {
  allowedOrigins,
  checkWebBoundary,
  directLoopback,
  localOperatorRequest,
} from '../ingress/security';
import { listen } from '../platform/listener';
import type { serverLock } from '../platform/server-lock';
import type { BrowserAuth } from '../ingress/browser-auth';
import { browserOrigins, browserWatch } from './browser';

declare const OVH_RELEASE_VERSION: string | undefined;

export function runtimeListeners(
  config: EffectiveConfig,
  current: () => ApiOptions,
  lock: Pick<ReturnType<typeof serverLock>, 'handler'>,
  audio: Parameters<typeof listen>[3],
) {
  const settings = config.values.server;
  const origins = current().origins;
  const browser = listen(
    settings.host,
    settings.port,
    lock.handler(runtimeHandler(current)),
    audio,
  );
  let agent: ReturnType<typeof listen> | undefined;
  try {
    settings.port = browser.port!;
    browserOrigins(config.values, browser.port!).forEach((origin) => origins.add(origin));
    if (settings.api_scope === 'local') {
      const agentOrigins = new Set<string>();
      agent = listen('127.0.0.1', settings.api_port ?? 0, runtimeHandler(current, agentOrigins));
      allowedOrigins('127.0.0.1', agent.port!).forEach((origin) => agentOrigins.add(origin));
      if (!settings.api_port) config.origins['server.api_port'] = 'listener';
      settings.api_port = agent.port!;
    }
  } catch (error) {
    void browser.stop(true);
    throw error;
  }
  return {
    url: browser.url.toString(),
    apiUrl: agent?.url.toString(),
    async stop(force: boolean) {
      await Promise.all([browser.stop(force), agent?.stop(force)]);
    },
  };
}

function runtimeHandler(current: () => ApiOptions, agentOrigins?: Set<string>) {
  let options: ApiOptions | undefined;
  let handler: ReturnType<typeof api>;
  return async (request: Request, peer?: string) => {
    const next = current();
    if (new URL(request.url).pathname === '/healthz')
      return localHealth(request, next.config.values.server, peer, agentOrigins === undefined);
    if (next !== options) {
      options = next;
      handler = api(agentOrigins ? { ...next, access: 'api', origins: agentOrigins } : next);
    }
    return handler(request, peer);
  };
}

function localHealth(
  request: Request,
  server: EffectiveConfig['values']['server'],
  peer: string | undefined,
  browser: boolean,
) {
  if (
    !browser ||
    request.method !== 'GET' ||
    !directLoopback(request, server.host, peer) ||
    !checkWebBoundary(request, allowedOrigins(server.host, server.port))
  )
    return new Response(null, { status: 404 });
  const version = typeof OVH_RELEASE_VERSION === 'undefined' ? '0.0.0' : OVH_RELEASE_VERSION;
  return new Response(`ok ${version}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function audioAccess(
  current: () => ApiOptions,
  hearing: boolean,
  browserAuth: BrowserAuth | undefined,
): Omit<NonNullable<Parameters<typeof runtimeListeners>[3]>, 'relay'> {
  return {
    async authorize(request, peer) {
      const options = current();
      const identity = await authorizeAudio(request, options);
      return identity instanceof Response
        ? identity
        : {
            localBrowser:
              hearing &&
              localOperatorRequest(request, options.config.values.server, peer, identity.kind),
          };
    },
    ...browserWatch(browserAuth),
  };
}
