import type { ResolvedLive } from '@ovh/core/contracts';
import type { toolServices } from '../tools';

export function callCatalog(resolved: ResolvedLive, services: ReturnType<typeof toolServices>) {
  return {
    ...services.voiceTools,
    ...(resolved.canonicalTools ? { definitions: () => services.tools.modelDefinitions() } : {}),
    resolved,
  };
}
