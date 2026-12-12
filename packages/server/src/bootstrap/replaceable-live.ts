import type { LiveAdapter, LiveEvent } from '@ovh/core/contracts';

/** Keeps tool and transcript subscriptions while replacing the provider between calls. */
export function replaceableLive(create: () => LiveAdapter) {
  let current = create();
  const listeners = new Set<(event: LiveEvent) => void>();
  const forward = (event: LiveEvent) => listeners.forEach((listener) => listener(event));
  let unsubscribe = current.subscribe(forward);
  const adapter: LiveAdapter = {
    get capabilities() {
      return current.capabilities;
    },
    get immediateWork() {
      return current.immediateWork ?? false;
    },

    connect: (input) => current.connect(input),
    inject: (input, mode) => current.inject(input, mode),
    sendAudio: (frame) => current.sendAudio(frame),
    reportPlayed: (progress) => current.reportPlayed(progress),
    submitToolResult: (id, envelope, generation) =>
      current.submitToolResult(id, envelope, generation),
    cancelResponse: () => current.cancelResponse(),
    activity: (speaking) => current.activity?.(speaking),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: (reason) => current.close(reason),
  };
  const bindOptionalPorts = () => {
    if (current.negotiate) adapter.negotiate = current.negotiate.bind(current);
    else delete adapter.negotiate;
    if (current.sendText) adapter.sendText = current.sendText.bind(current);
    else delete adapter.sendText;
    if (current.power) adapter.power = current.power.bind(current);
    else delete adapter.power;
    if (current.steer) adapter.steer = current.steer.bind(current);
    else delete adapter.steer;
  };
  bindOptionalPorts();
  return {
    adapter,
    current: () => current,
    refresh() {
      const next = create();
      unsubscribe();
      current.close();
      current = next;
      bindOptionalPorts();
      unsubscribe = current.subscribe(forward);
    },
  };
}
