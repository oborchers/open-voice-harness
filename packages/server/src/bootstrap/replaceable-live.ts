import type {
  LiveAdapter,
  LiveEvent,
  LiveTool,
  ResolvedLive,
  RuntimeConfig,
  VoiceUsageObserver,
} from '@ovh/core/contracts';

interface Offer {
  tools: LiveTool[];
  unconfirmed: Map<string, 'sent' | 'next-call'>;
}
function replaceableToolOffer() {
  let offer: Offer | undefined;
  return {
    get: () => offer,
    set(tools?: LiveTool[]) {
      offer = tools ? { tools, unconfirmed: new Map() } : undefined;
    },
    async update(adapter: LiveAdapter, tools: LiveTool[], changed: string[]) {
      const previous = offer;
      if (!previous) return 'next-call';
      let applied: Offer | undefined;
      const affected = new Set([...previous.unconfirmed.keys(), ...changed]);
      const status =
        (await adapter.updateTools?.(tools, () => {
          if (applied && offer === applied) {
            for (const name of affected) applied.unconfirmed.set(name, 'next-call');
          }
        })) ?? 'next-call';
      if (offer !== previous) return 'next-call';
      if (status !== 'next-call') {
        const unconfirmed = new Map<string, 'sent'>();
        if (status === 'sent') for (const name of affected) unconfirmed.set(name, 'sent');
        offer = applied = { tools, unconfirmed };
      }
      return status;
    },
  };
}

function bindOptionalPorts(adapter: LiveAdapter, current: LiveAdapter) {
  if (current.updateDelegation) adapter.updateDelegation = current.updateDelegation.bind(current);
  else delete adapter.updateDelegation;
  if (current.negotiate) adapter.negotiate = current.negotiate.bind(current);
  else delete adapter.negotiate;
  if (current.sendText) adapter.sendText = current.sendText.bind(current);
  else delete adapter.sendText;
  if (current.toolProgress) adapter.toolProgress = current.toolProgress.bind(current);
  else delete adapter.toolProgress;
  if (current.power) adapter.power = current.power.bind(current);
  else delete adapter.power;
  if (current.steer) adapter.steer = current.steer.bind(current);
  else delete adapter.steer;
}

/** Keeps tool and transcript subscriptions while replacing the provider between calls. */
export function replaceableLive(
  create: () => {
    adapter: LiveAdapter;
    adapterId: string;
    resolved: ResolvedLive;
    profile: RuntimeConfig['profile'];
    observeUsage?: VoiceUsageObserver;
  },
) {
  let current = create();
  const offer = replaceableToolOffer();
  const listeners = new Set<(event: LiveEvent) => void>();
  const forward = (event: LiveEvent) => listeners.forEach((listener) => listener(event));
  const subscribe = ({ adapter, observeUsage }: ReturnType<typeof create>) => {
    try {
      return adapter.subscribe((event) => {
        if (event.type === 'usage') observeUsage?.(event);
        forward(event);
      });
    } catch (error) {
      adapter.close();
      throw error;
    }
  };
  let unsubscribe = subscribe(current);
  const adapter: LiveAdapter = {
    get capabilities() {
      return current.adapter.capabilities;
    },
    get immediateWork() {
      return current.adapter.immediateWork ?? false;
    },

    connect(input, recording) {
      offer.set(input.tools ?? []);
      current.adapter.connect(input, recording);
    },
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
  bindOptionalPorts(adapter, current.adapter);
  return {
    adapter,
    current: () => current.adapter,
    adapterId: () => current.adapterId,
    resolved: () => current.resolved,
    profile: () => current.profile,
    toolOffer: offer.get,
    updateToolOffer: (tools: LiveTool[], changed: string[]) =>
      offer.update(current.adapter, tools, changed),
    refresh() {
      const next = create();
      unsubscribe();
      current.adapter.close();
      current = next;
      offer.set();
      bindOptionalPorts(adapter, current.adapter);
      unsubscribe = subscribe(next);
    },
  };
}
