import type { Store } from '@ovh/core';
import type { Scheduler } from '@ovh/core/contracts';

export function eventRetention(store: Pick<Store, 'prune'>, scheduler: Scheduler) {
  const interval = 60 * 60 * 1000;
  let cancel: (() => void) | undefined;
  function prune() {
    // Yield between batches, then check hourly once the expired rows are gone.
    let delay = interval;
    try {
      if (store.prune()) delay = 25;
    } catch (error) {
      console.warn('Event retention failed', error);
    }
    cancel = scheduler.after(delay, prune);
  }
  return {
    start: () => {
      cancel = scheduler.after(0, prune);
    },
    close: () => cancel?.(),
  };
}
