import type { EffectiveConfig } from '@ovh/core/contracts';
import { api, authorizeAudio } from '../ingress/api';
import type { ApiOptions } from '../ingress/api';
import { allowedOrigins, directLoopbackOrigin, localOperatorRequest } from '../ingress/security';
import { listen } from '../platform/listener';
import { scheduler } from '../platform/provider';
import type { serverLock } from '../platform/server-lock';
import type { BrowserAuth } from '../ingress/browser-auth';
import { browserOrigins, browserWatch } from './browser';

import { version } from '../version';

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
    audio && { ...audio, idleSeconds: settings.audio_websocket_idle_seconds },
  );
  let agent: ReturnType<typeof listen> | undefined;
  try {
    settings.port = browser.port!;
    browserOrigins(config.values, browser.port!).forEach((origin) => origins.add(origin));
    if (settings.api_scope === 'local') {
      const agentOrigins = new Set<string>();
      agent = listen(
        '127.0.0.1',
        settings.api_port ?? 0,
        lock.handler(runtimeHandler(current, agentOrigins)),
      );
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
      next.eventScheduler = scheduler;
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
  if (!browser || request.method !== 'GET' || !directLoopbackOrigin(request, server, peer))
    return new Response(null, { status: 404 });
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
            caller: identity.sender,
            localBrowser:
              hearing &&
              localOperatorRequest(request, options.config.values.server, peer, identity.kind),
          };
    },
    ...browserWatch(browserAuth),
  };
}

export function publishListener(
  lock: ReturnType<typeof serverLock>,
  listener: Pick<ReturnType<typeof runtimeListeners>, 'url' | 'apiUrl'>,
  close: () => void,
): void {
  try {
    lock.publish(listener.url, listener.apiUrl);
  } catch (error) {
    close();
    throw error;
  }
}
export function closeRuntime(
  resources: ({ close(): void } | undefined)[],
  listener: { stop(force: boolean): Promise<void> },
  lock: { release(): void },
  stopped: () => void,
): () => void {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    try {
      stopped();
      void listener.stop(true);
      for (const resource of resources) resource?.close();
    } finally {
      lock.release();
    }
  };
}
export function startListeners(
  config: Parameters<typeof runtimeListeners>[0],
  options: Parameters<typeof runtimeListeners>[1],
  lock: Parameters<typeof runtimeListeners>[2],
  audio: Parameters<typeof runtimeListeners>[3],
  resources: ({ close(): void } | undefined)[],
) {
  try {
    return runtimeListeners(config, options, lock, audio);
  } catch (error) {
    for (const resource of resources) resource?.close();
    throw error;
  }
}
