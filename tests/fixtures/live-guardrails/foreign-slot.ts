import type { LiveAdapterPorts } from '@ovh/core/contracts';

export function foreignSlot(ports: LiveAdapterPorts) {
  return ports.secret('summary.api_key');
}
