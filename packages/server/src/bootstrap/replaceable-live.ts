import type { LiveAdapter, LiveEvent, ResolvedLive, RuntimeConfig } from '@ovh/core/contracts';

/** Keeps tool and transcript subscriptions while replacing the provider between calls. */
export function replaceableLive(
  create: () => {
    adapter: LiveAdapter;
    adapterId: string;
    resolved: ResolvedLive;
    profile: RuntimeConfig['profile'];
  },
) {
  let current = create();
  const listeners = new Set<(event: LiveEvent) => void>();
  const forward = (event: LiveEvent) => listeners.forEach((listener) => listener(event));
  const subscribe = (adapter: LiveAdapter) => {
    try {
      return adapter.subscribe(forward);
    } catch (error) {
      adapter.close();
      throw error;
    }
  };
  let unsubscribe = subscribe(current.adapter);
  const adapter: LiveAdapter = {
    get capabilities() {
      return current.adapter.capabilities;
    },
    get immediateWork() {
      return current.adapter.immediateWork ?? false;
    },

    connect: (input, recording) => current.adapter.connect(input, recording),
    inject: (input, mode) => current.adapter.inject(input, mode),
    sendAudio: (frame) => current.adapter.sendAudio(frame),
    reportPlayed: (progress) => current.adapter.reportPlayed(progress),
    submitToolResult: (id, envelope, generation) =>
      current.adapter.submitToolResult(id, envelope, generation),
    cancelResponse: () => current.adapter.cancelResponse(),
    activity: (speaking) => current.adapter.activity?.(speaking),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: (reason) => current.adapter.close(reason),
  };
  const bindOptionalPorts = () => {
    if (current.adapter.updateDelegation)
      adapter.updateDelegation = current.adapter.updateDelegation.bind(current.adapter);
    else delete adapter.updateDelegation;
    if (current.adapter.negotiate)
      adapter.negotiate = current.adapter.negotiate.bind(current.adapter);
    else delete adapter.negotiate;
    if (current.adapter.sendText) adapter.sendText = current.adapter.sendText.bind(current.adapter);
    else delete adapter.sendText;
    if (current.adapter.toolProgress)
      adapter.toolProgress = current.adapter.toolProgress.bind(current.adapter);
    else delete adapter.toolProgress;
    if (current.adapter.power) adapter.power = current.adapter.power.bind(current.adapter);
    else delete adapter.power;
    if (current.adapter.steer) adapter.steer = current.adapter.steer.bind(current.adapter);
    else delete adapter.steer;
  };
  bindOptionalPorts();
  return {
    adapter,
    current: () => current.adapter,
    adapterId: () => current.adapterId,
    resolved: () => current.resolved,
    profile: () => current.profile,
    refresh() {
      const next = create();
      unsubscribe();
      current.adapter.close();
      current = next;
      bindOptionalPorts();
      unsubscribe = subscribe(next.adapter);
    },
  };
}
