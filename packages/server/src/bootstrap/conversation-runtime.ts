import type { Store, EffectGate } from '@ovh/core';
import type {
  SessionId,
  RuntimeConfig,
  ResultImageKeeper,
  CallControlInput,
} from '@ovh/core/contracts';
import type { VoiceRelay } from '../ingress/audio';
import type { configuration } from './configuration';
import type { VoiceRuntimePorts } from './runtime-ports';
import type { LiveRegistry } from './live-registry';
import type { MessageRouting } from './agents';
import { runtimeLive } from './replaceable-live';
import { liveVoice } from './live-selection-changes';
import { toolServices } from './tools';
import { agentRuntime } from './agents';
import { agentKeys } from './agent-keys';
import { agentModelStore } from './agent-model-store';
import { toolInputs } from './artifact-tool-input';
import { builtinPorts } from './builtin';
import { activeCallModels } from './voice';
import { workspaceSecrets } from './secrets';
import { forwardedAttachmentLimit, type AttachmentFiles } from '../platform/attachments';
import { agentAdapters, agentSettings, voiceMcpReload } from './conversation/settings';
import { attachTyped } from './conversation/typed-runtime';
import { agentAttachmentContent } from './conversation/attachments';
import { callPolicy, voiceDispatcher, callAudio } from './call/runtime';
import { ownedVoice } from './call/owned-voice';

export { bindVoicePorts, type RuntimePorts, type VoiceRuntimePorts } from './runtime-ports';

export function prepareVoice(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  sessionId: import('@ovh/core/contracts').SessionId,
  context: {
    files: AttachmentFiles;
    messageRouting?: MessageRouting;
  },
) {
  const services = toolServices(store, sessionId, loaded, ports.searchBackends, ports);
  let voice: ReturnType<typeof assembleVoice> | undefined;
  const keepImage = (data: string) => context.files.keepImage(sessionId, data);
  const gate = services.createGate((input) => {
    const recent = store.modelHistory.recentAttachments(
      sessionId,
      forwardedAttachmentLimit,
      voice?.audio.callActive ? store.voice.transcriptStart(sessionId)?.sequence : undefined,
    );
    // Files that the arguments name go last, so the limit of the receiver keeps them.
    const named = context.files.named(sessionId, input);
    const others = recent.filter(
      ({ reference }) => !named.some((entry) => entry.reference === reference),
    );
    return context.files.forward(sessionId, [...others, ...named]);
  }, keepImage);
  const tools = services.bind(gate);
  const cleanup = [() => tools.close()];
  try {
    voice = assembleVoice(loaded, ports, store, sessionId, {
      ...context,
      services,
      gate,
      tools,
      cleanup,
      keepImage,
    });
    return voice;
  } catch (error) {
    for (const close of cleanup) close();
    throw error;
  }
}

function assembleVoice(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  sessionId: SessionId,
  context: {
    files: AttachmentFiles;
    messageRouting?: MessageRouting;
    services: ReturnType<typeof toolServices>;
    gate: EffectGate;
    tools: ReturnType<ReturnType<typeof toolServices>['bind']>;
    cleanup: Array<() => void>;
    keepImage: ResultImageKeeper;
  },
) {
  const { files, messageRouting, services, gate, tools, cleanup, keepImage } = context;
  const provider = runtimeLive(loaded, ports, store, sessionId, services);
  cleanup.unshift(() => provider.adapter.close());
  const adapters = runtimeAdapters(loaded, ports, store, { services, gate, provider });
  const agentControl = agentRuntime({
    store,
    sessionId: sessionId,
    config: loaded.config.values,
    cwd: loaded.cwd,
    trustedAgentFolders: loaded.trustedAgentFolders,
    adapters,
    preferredAgent: provider.preferredAgent,
    betweenCallMessagesSpoken: () => betweenCallDelivery(provider.profile()),
    beforePermission: services.beforePermission,
    keepImage,
    attachments: (ids) => agentAttachmentContent(files, store, sessionId, ids),
    storedFile: (session, id) => files.uploaded(session, id),
    documents: files,
    ...callPorts(() => owned.audio),
    ...(messageRouting ? { messageRouting } : {}),
  });
  cleanup.unshift(() => agentControl.close());
  services.approval.bind(agentControl.inputs);
  services.remoteTasks.start(agentControl.messages, keepImage);
  const dispatcher = voiceDispatcher(store, sessionId, provider, services, {
    gate,
    messages: agentControl.messages,
    timers: ports.liveScheduler,
    resolveToolInput: toolInputs(store, sessionId, services.mcp, provider.preferredAgent),
    delivered: callResultPort(() => owned.audio),
  });
  cleanup.unshift(() => dispatcher.close());
  const owned = ownedVoice(
    {
      live: provider.adapter,
      services,
      tools,
      agentControl,
      dispatcher,
      gate,
      callToolPolicy: () => callPolicy(provider, services),
      callProfile: provider.profile,
    },
    () =>
      callAudio(loaded, ports, store, sessionId, { provider, services, agentControl, dispatcher }),
    profileRevision(loaded.config, provider),
  );
  cleanup.splice(0, cleanup.length, () => owned.close());
  return {
    ...attachTyped(owned, { loaded, ports, store, sessionId, files }),
    get audio() {
      return owned.audio;
    },
    liveProvider: provider.current,
    liveVoice: () => liveVoice(provider.adapterId(), provider.resolved()),
    liveResolved: provider.resolved,
    ...voiceMcpReload(provider, services, loaded, () => owned.audio.callState.ready),
    callModels: runtimeCallModels(loaded, ports, provider, owned),
    agentSettings: agentSettings(provider, services, agentControl),
  };
}

function runtimeAdapters(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  parts: {
    services: ReturnType<typeof toolServices>;
    gate: EffectGate;
    provider: ReturnType<typeof runtimeLive>;
  },
) {
  const { services, gate, provider } = parts;
  const adapters = agentAdapters(services, ports.agents);
  adapters.savedModels ??= agentModelStore(loaded.home);
  adapters.keys ??= agentKeys(
    loaded.home,
    () => loaded.config.values.profile,
    workspaceSecrets(loaded, ports.secrets),
  );
  adapters.builtin ??= builtinPorts(
    { ...services, usageStore: store },
    gate,
    workspaceSecrets(loaded, ports.secrets),
    () => provider.resolved().readOnlyTools === true,
  );
  return adapters;
}

/** The call tool reaches the relay of the conversation, which is built after its tools. */
function callPorts(audio: () => VoiceRelay) {
  return {
    controlCall: (action: CallControlInput['action'], spoken: boolean) =>
      audio().controlCall(action, spoken),
  };
}

/** A hang-up of the model takes effect once the model has the result of its call. */
function callResultPort(audio: () => VoiceRelay) {
  return (name: string) => {
    if (name === 'call_control') audio().toolResultDelivered();
  };
}

function configuredVoice(registry: LiveRegistry, profile: RuntimeConfig['profile']) {
  const { descriptor, resolved } = registry.resolveLive(profile);
  return liveVoice(descriptor.id, resolved);
}

function profileRevision(
  config: ReturnType<typeof configuration>['config'],
  provider: ReturnType<typeof runtimeLive>,
) {
  const profile = () => JSON.stringify(config.values.profile);
  let revision = profile();
  return {
    refresh() {
      const next = profile();
      if (revision !== next) {
        provider.refresh();
        provider.preferredAgent();
        revision = next;
      }
    },
    changed: () => revision !== profile(),
  };
}

function betweenCallDelivery(profile: RuntimeConfig['profile']): boolean {
  return profile.live.adapters?.[profile.live.adapter ?? '']?.betweenCallMessagesSpoken !== false;
}

function runtimeCallModels(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  provider: ReturnType<typeof runtimeLive>,
  owned: ReturnType<typeof ownedVoice>,
) {
  return activeCallModels(
    () => owned.audio.callState.ready,
    provider,
    () => configuredVoice(ports.liveRegistry, loaded.config.values.profile),
    Boolean(ports.dispatcherModel),
  );
}
