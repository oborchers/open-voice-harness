import type { LiveSocketFactory } from '@ovh/core/contracts';

/** A usage update or transport close does not acknowledge session.close. */
export function observeProviderClose(provider: LiveSocketFactory) {
  let acknowledged = false;
  let confirm!: () => void;
  const done = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  const sockets: LiveSocketFactory = {
    open(events) {
      return provider.open({
        ...events,
        message(raw) {
          const event = JSON.parse(raw) as { type?: string };
          if (event.type === 'session.closed') {
            acknowledged = true;
            confirm();
          }
          events.message(raw);
        },
      });
    },
  };
  return {
    sockets,
    done,
    get acknowledged() {
      return acknowledged;
    },
  };
}
