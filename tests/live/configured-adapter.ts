import type { LiveSocketFactory, RuntimeConfig } from '@ovh/core/contracts';
import { liveAdapter } from '../../packages/server/src/bootstrap/voice';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { environment } from '../../packages/server/src/platform/runtime';

export function configuredLive(config: RuntimeConfig, sockets?: LiveSocketFactory) {
  return liveAdapter(liveRegistry().resolveLive(config.profile), {
    sockets,
    key: (defaultEnv) => () => environment(defaultEnv ?? '') ?? '',
  });
}

export function resolvedLive(profile: RuntimeConfig['profile']) {
  return liveRegistry().resolveLive(profile).resolved;
}
