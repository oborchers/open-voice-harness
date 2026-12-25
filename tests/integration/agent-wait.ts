import type { Store } from '@ovh/core';
import type { TaskId } from '@ovh/core/contracts';

export function waitAgentTask(store: Store, id: TaskId, ...states: string[]): Promise<void> {
  if (states.includes(store.record(id)?.state ?? '')) return Promise.resolve();
  return new Promise<void>((done) => {
    const stop = store.subscribe((event) => {
      const record = event.data as { id?: string; state?: string };
      if (
        event.type === 'record.changed' &&
        record.id === id &&
        states.includes(record.state ?? '')
      ) {
        stop();
        done();
      }
    });
  });
}
