import type { Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

function object(value: unknown): { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: unknown })
    : {};
}
/** Retain the latest observed metrics per task; progress snapshots must not be summed. */
export function reportBuiltin(events: Event[]) {
  const tasks = new Map<
    string,
    { taskId: string; state: unknown; usage: { [key: string]: unknown } }
  >();
  for (const event of events) {
    if (event.type !== 'record.changed') continue;
    const record = eventData(event);
    const id = record['id'];
    const usage = object(object(record['data'])['usage']);
    if (
      typeof id !== 'string' ||
      !id.startsWith('task_') ||
      typeof usage['compactions'] !== 'number'
    )
      continue;
    tasks.set(id, { taskId: id, state: record['state'], usage });
  }
  return [...tasks.values()];
}
