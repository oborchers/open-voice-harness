import type { Store, EffectGate } from '@ovh/core';
import type { JsonValue, SessionId, Scheduler } from '@ovh/core/contracts';
import type { runtimeLive } from '../replaceable-live';
import type { toolServices } from '../tools';
import type { agentRuntime } from '../agents';
import type { agentToolInput } from '../agent-tool-input';
import { ToolDispatcher } from '../tool-dispatcher';
import { clientToolAllowed } from '../client-policy';
import { voiceRelay } from '../voice';
import type { configuration } from '../configuration';
import type { VoiceRuntimePorts } from '../runtime-ports';
import { summarySecrets, workspaceSecrets } from '../secrets';
import { clock } from '../../platform/runtime';
import { scheduler } from '../../platform/provider';
import { callCatalog } from './catalog';

function stopTools(services: ReturnType<typeof toolServices>, gate: EffectGate): void {
  gate.cancel();
  services.runtime.stop();
}

export function callPolicy(
  provider: ReturnType<typeof runtimeLive>,
  services: ReturnType<typeof toolServices>,
) {
  const { needsDispatcher, readOnlyTools } = provider.resolved();
  if (!needsDispatcher) return () => true;
  const profile = provider.profile();
  const catalog = services.tools.modelDefinitions();
  return (name: string, input?: JsonValue) =>
    catalog.some(
      (tool) => tool.name === name && clientToolAllowed(profile, tool, readOnlyTools, input),
    );
}

export function voiceDispatcher(
  store: Store,
  sessionId: SessionId,
  provider: ReturnType<typeof runtimeLive>,
  services: ReturnType<typeof toolServices>,
  options: {
    gate: EffectGate;
    messages: ReturnType<typeof agentRuntime>['messages'];
    timers: Scheduler | undefined;
    resolveToolInput: ReturnType<typeof agentToolInput>;
  },
) {
  return new ToolDispatcher({
    store,
    sessionId,
    live: provider.adapter,
    adapterId: provider.adapterId,
    gate: options.gate,
    now: () => clock.now(),
    stop: () => stopTools(services, options.gate),
    background: {
      scheduler: options.timers ?? scheduler,
      profile: provider.profile,
      result: (name, result) => options.messages.toolResult(name, result),
      warmCatalog: () => {
        const { enabled } = provider.profile().tools ?? {};
        if (provider.resolved().offerTools && (!enabled || enabled.includes('mcp_discover')))
          services.mcp.warmCatalog();
      },
    },
    allowed: (name, input) => callPolicy(provider, services)(name, input),
    resolveInput: options.resolveToolInput,
    tools: () => services.tools.modelDefinitions(),
    canonical: () => provider.resolved().canonicalTools === true,
    userTranscript: (event) => {
      const { name } = event;
      if (
        name !== 'mcp_call' &&
        name !== 'inbox_answer' &&
        !services.mcp.serverFor(name) &&
        !(name === 'web_search' && provider.profile().tools?.search?.provider === 'mcp')
      )
        return;
      const start = store.voice.transcriptStart(sessionId);
      if (start) return store.conversations.userTranscript(sessionId, { start, response: event });
      const time = clock.now();
      return {
        sessionId,
        since: time,
        requestedAt: time,
        sinceSequence: null,
        entries: [],
        none: true,
      };
    },
  });
}

export function callAudio(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  sessionId: SessionId,
  context: {
    provider: ReturnType<typeof runtimeLive>;
    services: ReturnType<typeof toolServices>;
    agentControl: ReturnType<typeof agentRuntime>;
    dispatcher: ToolDispatcher;
  },
) {
  const { provider, services, agentControl, dispatcher } = context;
  const profile = provider.profile();
  const resolved = provider.resolved();
  return voiceRelay(
    store,
    sessionId,
    { ...loaded, config: { ...loaded.config, values: { ...loaded.config.values, profile } } },
    provider.adapter,
    {
      ...callCatalog(resolved, services),
      language:
        loaded.config.origins['profile.language'] === 'defaults' ? undefined : profile.language,
      timers: ports.liveScheduler,
      spend:
        resolved.maxCostUsd && resolved.billing
          ? ports.liveRegistry.spend(resolved.billing.adapter)
          : undefined,
      hearingCapture: ports.hearingCapture,
      summarySecrets: summarySecrets(profile, workspaceSecrets(loaded, ports.secrets)).resolve,
      summaryTransport: ports.summaryTransport,
      attention: agentControl.attention,
      backgroundWork: () => dispatcher.hasDeferred,
      endSession: () => {
        dispatcher.endCall();
        agentControl.inputs.endSession();
      },
      expireVoiceMessages: agentControl.expireVoiceMessages,
      earconAssets:
        typeof ports.earconAssets === 'function' ? ports.earconAssets() : ports.earconAssets,
      ...(ports.voiceActivity
        ? { callState: (active: boolean) => ports.voiceActivity!(sessionId, active) }
        : {}),
    },
  );
}
