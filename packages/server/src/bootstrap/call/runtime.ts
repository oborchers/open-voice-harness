import type { Store, EffectGate } from '@ovh/core';
import type { JsonValue, SessionId, Scheduler, ToolInputResolver } from '@ovh/core/contracts';
import type { runtimeLive } from '../replaceable-live';
import type { toolServices } from '../tools';
import type { agentRuntime } from '../agents';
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
  // Read for each check, so that a tool that a search just found is allowed, too.
  return (name: string, input?: JsonValue) =>
    services.tools
      .modelDefinitions()
      .some(
        (tool) =>
          tool.name === name &&
          clientToolAllowed(profile, tool, readOnlyTools, input, services.tools.connected(name)),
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
    resolveToolInput: ToolInputResolver;
    delivered(name: string): void;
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
      loadCatalogs: () => {
        if (provider.resolved().offerTools) services.mcpCatalogs.loadMissing();
      },
    },
    allowed: (name, input) => callPolicy(provider, services)(name, input),
    resolveInput: options.resolveToolInput,
    delivered: (name) => options.delivered(name),
    tools: () => services.tools.modelDefinitions(),
    canonical: () => provider.resolved().canonicalTools === true,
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
      watchServers: (returned) =>
        services.mcp.watchOutages((server) => {
          services.mcpCatalogs.refresh(server);
          returned(server);
        }),
      endSession: () => {
        dispatcher.endCall();
        agentControl.inputs.endSession();
      },
      expireVoiceMessages: agentControl.expireVoiceMessages,
      earconAssets:
        typeof ports.earconAssets === 'function' ? ports.earconAssets() : ports.earconAssets,
      workingSound: ports.workingSound,
      ...(ports.voiceActivity
        ? { callState: (active: boolean) => ports.voiceActivity!(sessionId, active) }
        : {}),
    },
  );
}
