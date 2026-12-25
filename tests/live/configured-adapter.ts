import type { LiveSocketFactory, RuntimeConfig, WebRtcProvider } from '@ovh/core/contracts';
import { liveAdapter } from '../../packages/server/src/bootstrap/voice';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { liveSecrets } from '../../packages/server/src/bootstrap/secrets';

export function configuredLive(
  config: RuntimeConfig,
  sockets?: LiveSocketFactory,
  webRtc?: WebRtcProvider,
) {
  const selection = liveRegistry().resolveLive(config.profile);
  return liveAdapter(selection, {
    sockets,
    webRtc,
    secret: liveSecrets(config.profile, selection.descriptor, { home: '.' }).resolve,
  });
}

export function resolvedLive(profile: RuntimeConfig['profile']) {
  return liveRegistry().resolveLive(profile).resolved;
}
