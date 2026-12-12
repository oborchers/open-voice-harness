import type { EffectiveConfig } from '@ovh/core/contracts';
import { api } from '../ingress/api';
import type { ApiOptions } from '../ingress/api';
import { allowedOrigins } from '../ingress/security';
import { listen } from '../platform/listener';
import type { serverLock } from '../platform/server-lock';
import { browserOrigins } from './browser';

export function runtimeListeners(
  config: EffectiveConfig,
  options: ApiOptions,
  lock: Pick<ReturnType<typeof serverLock>, 'handler'>,
  audio: Parameters<typeof listen>[3],
) {
  const settings = config.values.server;
  const local = settings.api_scope === 'local';
  options.access = local ? 'browser' : 'shared';
  const browser = listen(settings.host, settings.port, lock.handler(api(options)), audio);
  let agent: ReturnType<typeof listen> | undefined;
  try {
    browserOrigins(config.values, browser.port!).forEach((origin) => options.origins.add(origin));
    if (local) {
      const origins = new Set<string>();
      agent = listen(
        '127.0.0.1',
        settings.api_port ?? 0,
        api({ ...options, access: 'api', origins }),
      );
      allowedOrigins('127.0.0.1', agent.port!).forEach((origin) => origins.add(origin));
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
