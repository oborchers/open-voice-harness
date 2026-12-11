import type { Event } from '@ovh/core/contracts';
export function eventData(event: Event): { [key: string]: unknown } {
  const data = event.data;
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {};
}
