import type { Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
import type { configuration } from './configuration';
import type { VoiceRuntimePorts } from './runtime-ports';
import type { toolServices } from './tools';
import { activePreferredAgent } from './agent-settings';
import { liveAdapter } from './voice';
import { liveSecrets, workspaceSecrets } from './secrets';
import { delegatedUsage, voiceUsage } from './live-usage';
import { clientDispatcherPorts } from './client-dispatcher';
import { callCatalog } from './call/catalog';
import { toolOfferRecord, type ToolOfferObserver } from './tool-offer-record';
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
function replaceableToolOffer(observer?: ToolOfferObserver) {
  let offer: Offer | undefined;
  /** The last declarations the provider took. A refusal falls back to them. */
  let confirmed: LiveTool[] = [];
  /** Declarations the provider refused. They stay out for this conversation. */
  const refused = new Set<string>();
  const onRefused = new Set<() => void>();
  const admitted = (tools: LiveTool[]) =>
    tools.filter((tool) => !refused.has(JSON.stringify(tool)));
  return {
    /** What the owner of the offer reads. */
    reads: {
      toolOffer: () => offer,
      admitted,
      onRefused: (listener: () => void) => void onRefused.add(listener),
    },
    set(tools?: LiveTool[]) {
      offer = tools ? { tools, unconfirmed: new Map() } : undefined;
      confirmed = tools ?? [];
    },
    forgetRefusals: () => refused.clear(),
    async update(adapter: LiveAdapter, tools: LiveTool[], changed: string[]) {
      const previous = offer;
      if (!previous) return 'next-call';
      let applied: Offer | undefined;
      const base = confirmed;
      const taken = new Set(base.map((tool) => JSON.stringify(tool)));
      const added = tools.filter((tool) => !taken.has(JSON.stringify(tool)));
      const affected = new Set([...previous.unconfirmed.keys(), ...changed]);
      // Each update has its own refusal, which can arrive late and after the acknowledgment.
      const rejected = () => {
        const known = refused.size;
        // Only a connected schema is foreign. A tool of OVH, such as the search, is never dropped.
        for (const tool of added) if (tool.name.includes('__')) refused.add(JSON.stringify(tool));
        if (applied && offer === applied) {
          const unconfirmed = new Map([...affected].map((name) => [name, 'next-call' as const]));
          offer = { tools: base, unconfirmed };
          confirmed = base;
        }
        observer?.changed(previous.tools, tools, 'rejected');
        // Only a new refusal changes the offer, so that telling about it cannot repeat forever.
        if (refused.size > known) onRefused.forEach((listener) => listener());
      };
      const status = (await adapter.updateTools?.(tools, rejected)) ?? 'next-call';
      if (offer !== previous) return 'next-call';
      observer?.changed(previous.tools, tools, status);
      if (status !== 'next-call') {
        const unconfirmed = new Map<string, 'sent'>();
        if (status === 'sent') for (const name of affected) unconfirmed.set(name, 'sent');
        else confirmed = tools;
        offer = applied = { tools, unconfirmed };
      }
      return status;
    },
  };
}

function bindOptionalPorts(adapter: LiveAdapter, current: LiveAdapter) {
  if (current.updateTools) adapter.updateTools = current.updateTools.bind(current);
  else delete adapter.updateTools;
  if (current.updateDelegation) adapter.updateDelegation = current.updateDelegation.bind(current);
  else delete adapter.updateDelegation;
  if (current.negotiate) adapter.negotiate = current.negotiate.bind(current);
  else delete adapter.negotiate;
  if (current.appendAssistant) adapter.appendAssistant = current.appendAssistant.bind(current);
  else delete adapter.appendAssistant;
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
  observer?: ToolOfferObserver,
) {
  let current = create();
  const offer = replaceableToolOffer(observer);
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
    get delegatedWork() {
      return current.adapter.delegatedWork ?? false;
    },

    connect(input, recording) {
      const tools = input.tools && offer.reads.admitted(input.tools);
      const connection = tools ? { ...input, tools } : input;
      offer.set(connection.tools ?? []);
      observer?.opened(connection, current.adapterId);
      current.adapter.connect(connection, recording);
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
    ...offer.reads,
    updateToolOffer: (tools: LiveTool[], changed: string[]) =>
      offer.update(current.adapter, tools, changed),
    refresh() {
      const next = create();
      unsubscribe();
      current.adapter.close();
      current = next;
      offer.set();
      offer.forgetRefusals();
      bindOptionalPorts(adapter, current.adapter);
      unsubscribe = subscribe(next);
    },
  };
}

export function runtimeLive(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  sessionId: SessionId,
  services: ReturnType<typeof toolServices>,
) {
  const provider = replaceableLive(
    () => {
      const profile = structuredClone(loaded.config.values.profile);
      const secrets = workspaceSecrets(loaded, ports.secrets);
      const selection = ports.liveRegistry.resolveLive(profile);
      const observeUsage = voiceUsage(store, sessionId, selection.resolved.billing);
      const adapter =
        ports.live?.(sessionId) ??
        liveAdapter(selection, {
          sockets: ports.liveSockets,
          webRtc: ports.webRtc,
          timers: ports.liveScheduler,
          secret: liveSecrets(profile, selection.descriptor, secrets).resolve,
          delegatedUsage: delegatedUsage(store, sessionId, selection.descriptor.id),
          lateVoiceUsage: observeUsage,
          dispatcher: clientDispatcherPorts({
            enabled: selection.resolved.needsDispatcher,
            profile,
            store,
            sessionId,
            secrets,
            validate: (name, input) => services.tools.validateArguments(name, input),
            ...(ports.dispatcherModel ? { model: ports.dispatcherModel } : {}),
          }),
        });
      return {
        adapter,
        adapterId: selection.descriptor.id,
        resolved: selection.resolved,
        profile,
        observeUsage,
      };
    },
    toolOfferRecord(store, sessionId),
  );
  return {
    ...provider,
    preferredAgent: () =>
      activePreferredAgent(ports.preferredAgent, {
        profile: provider.profile(),
        catalog: callCatalog(provider.resolved(), services),
      }),
  };
}
