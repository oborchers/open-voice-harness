import type { ApiOptions } from '../ingress/api';
import { configuredEarcons } from '../platform/earcon-assets';
import type { configuration } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import { declaredHttpTools } from './http';
import type { liveRegistry } from './live-registry';
import { configuredLiveSettings } from './live-settings';

export function prepareConfiguration(
  target: ReturnType<typeof configuration>,
  loaded: ReturnType<typeof configuration> | undefined,
  registry: ReturnType<typeof liveRegistry>,
  ports: RuntimePorts,
) {
  if (loaded) inheritListener(target.config, loaded.config);
  registry.validateProfiles(target.config.values.profile);
  // A broken tool file must fail here, while the running runtime is still open.
  declaredHttpTools(target);
  const earcons = configuredEarcons(target);
  const settings = configuredLiveSettings(target, registry, ports, earcons.paths);
  const configured = target.config.values.profile.live.adapter !== undefined;
  if (configured) registry.resolveLive(target.config.values.profile);
  return { earcons, settings, configured };
}

function inheritListener(target: ApiOptions['config'], source: ApiOptions['config']): void {
  target.values.server = { ...source.values.server };
  for (const [field, origin] of Object.entries(source.origins))
    if (field.startsWith('server.')) target.origins[field] = origin;
}
