import type { Store } from '@ovh/core';
import type { TaskId } from '@ovh/core/contracts';

export function waitAgentTask(store: Store, id: TaskId, state: string): Promise<void> {
  if (store.record(id)?.state === state) return Promise.resolve();
  return new Promise<void>((done) => {
    const stop = store.subscribe((event) => {
      const record = event.data as { id?: string; state?: string };
      if (event.type === 'record.changed' && record.id === id && record.state === state) {
        stop();
        done();
      }
    });
  });
}
