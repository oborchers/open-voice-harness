import { liveVoice, matchesVoice } from './live-selection-changes';
import { conversationSummary, summaryModelId } from './summary';
import type { Store } from '@ovh/core';
import type {
  LiveAdapter,
  AttentionSignal,
  LiveSocketFactory,
  RuntimeConfig,
  EffectiveConfig,
  SessionId,
  LiveTool,
  HostedTool,
  WebRtcProvider,
  ClientDispatcherPorts,
  DelegatedUsage,
  VoiceUsageObserver,
  SlotResolver,
  SummaryTransport,
  Scheduler,
  ResolvedLive,
  SelectedLive,
} from '@ovh/core/contracts';
import { VoiceRelay, type RelayOptions } from '../ingress/audio';
import type { LiveSpend } from '../ingress/voice-limits';
import { LastClient } from '../ingress/lease';
import { liveHttp, liveSockets, scheduler } from '../platform/provider';
import { clock, digest, newToken } from '../platform/runtime';
import { clientToolAllowed } from './client-policy';
import { instructionCore, planWithConnected } from './live-instructions';
import type { instructionSources } from './live-instructions';

export function liveAdapter(
  selection: SelectedLive,
  overrides: {
    sockets?: LiveSocketFactory | undefined;
    webRtc?: WebRtcProvider | undefined;
    secret: SlotResolver;
    timers?: Scheduler | undefined;
    dispatcher?: ClientDispatcherPorts | undefined;
    delegatedUsage?: ((event: DelegatedUsage) => void) | undefined;
    lateVoiceUsage?: VoiceUsageObserver | undefined;
  },
): LiveAdapter {
  return selection.create({
    scheduler: overrides.timers ?? scheduler,
    digest,
    socket: (options) => overrides.sockets ?? liveSockets(options),
    http: liveHttp,
    secret: overrides.secret,
    ...(overrides.webRtc ? { webRtc: overrides.webRtc } : {}),
    ...(overrides.dispatcher ? { dispatcher: overrides.dispatcher } : {}),
    ...(overrides.delegatedUsage ? { delegatedUsage: overrides.delegatedUsage } : {}),
    ...(overrides.lateVoiceUsage ? { lateVoiceUsage: overrides.lateVoiceUsage } : {}),
  });
}

export function voiceRelay(
  store: Store,
  sessionId: SessionId,
  loaded: { config: EffectiveConfig; cwd: string; home: string },
  live: LiveAdapter,
  tools: {
    resolved: ResolvedLive;
    language?: string | undefined;
    definitions(): LiveTool[];
    hostedTools: HostedTool[];
    connected?(name: string): boolean;
    room?: { exceeded: boolean };
    named?(tools: LiveTool[]): LiveTool[];
    withoutSpareCall?(tools: LiveTool[]): LiveTool[];
    instructions(): ReturnType<typeof instructionSources>;
    startCall(): void;
    finishCall?(): void;
    attention?: AttentionSignal;
    endSession?: () => void;
    expireVoiceMessages?: () => void;
    callState?: (active: boolean) => void;
    backgroundWork?: () => boolean;
    watchServers?: RelayOptions['watchServers'];
    hearingCapture?: import('@ovh/core/contracts').HearingCapture | undefined;
    summarySecrets: SlotResolver;
    summaryTransport?: SummaryTransport | undefined;
    timers?: Scheduler | undefined;
    spend?: LiveSpend | undefined;
    earconAssets?: RuntimeConfig['profile']['earcon_assets'];
    workingSound?: RelayOptions['workingSound'];
  },
) {
  const { resolved } = tools;
  const config = loaded.config.values;
  const core = instructionCore(loaded);
  const catalog = () => voiceToolCatalog(config.profile, tools);
  return new VoiceRelay({
    store,
    sessionId,
    live,
    resolved,
    lease: new LastClient(),
    profile: config.profile,
    earconAssets: tools.earconAssets,
    workingSound: tools.workingSound,
    scheduler: tools.timers ?? scheduler,
    spend: tools.spend,
    hearingCapture: tools.hearingCapture,
    digest,
    callLifecycle: tools,
    recordingProfile: () =>
      recordingProfile(config.profile, [...core.core, ...tools.instructions()]),
    token: newToken,
    summary: !resolved.summary
      ? undefined
      : conversationSummary(
          store,
          sessionId,
          config.profile,
          tools.summaryTransport,
          tools.summarySecrets,
        ),
    ...voiceHooks(tools),
    input: () => {
      const available = catalog();
      const timestamp = resolved.summary
        ? `${clock.now()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`
        : undefined;
      const changeable = live.updateTools !== undefined && !tools.resolved.fixedTools;
      const input = instructionCore(loaded, timestamp);
      const connection = plannedConnection(tools, input, available, changeable);
      return { ...connection, ...(tools.language ? { language: tools.language } : {}) };
    },
  });
}

/** Plans one provider connection and notes whether connected tools found no room in it. */
function plannedConnection(
  tools: {
    resolved: ResolvedLive;
    instructions(): ReturnType<typeof instructionSources>;
    connected?(name: string): boolean;
    room?: { exceeded: boolean };
    named?(tools: LiveTool[]): LiveTool[];
    withoutSpareCall?(tools: LiveTool[]): LiveTool[];
  },
  core: ReturnType<typeof instructionCore>,
  available: ReturnType<typeof voiceToolCatalog>,
  changeable: boolean,
) {
  const connected = ({ name }: LiveTool) => tools.connected?.(name) === true;
  const { connection } = planWithConnected(core, tools.instructions(), tools.resolved, available, {
    connected: (name) => tools.connected?.(name) === true,
    // Applied before planning, so that the instructions list the tools that are really offered.
    offered: (offer) => (changeable ? (tools.withoutSpareCall?.(offer) ?? offer) : offer),
  });
  if (tools.room)
    tools.room.exceeded = available.tools.some(connected) && !connection.tools?.some(connected);
  return tools.named ? { ...connection, tools: tools.named(connection.tools ?? []) } : connection;
}

function voiceHooks(
  tools: Pick<
    RelayOptions,
    'attention' | 'endSession' | 'expireVoiceMessages' | 'callState' | 'backgroundWork'
  > &
    Pick<RelayOptions, 'watchServers'>,
) {
  const { attention, endSession, expireVoiceMessages, callState, backgroundWork } = tools;
  const { watchServers } = tools;
  return {
    ...(watchServers ? { watchServers } : {}),
    ...(attention ? { attention } : {}),
    ...(endSession ? { endSession } : {}),
    ...(expireVoiceMessages ? { expireVoiceMessages } : {}),
    ...(callState ? { callState } : {}),
    ...(backgroundWork ? { backgroundWork } : {}),
  };
}

function recordingProfile(profile: RuntimeConfig['profile'], parts: { text: string }[]) {
  const adapter = profile.live.adapter;
  return JSON.stringify({
    prompt: parts.map(({ text }) => text).join('\n'),
    adapter,
    credentials: profile.live.adapters?.[adapter ?? '']?.secrets,
    secretStore: profile.secret_store,
  });
}

export function voiceToolCatalog(
  profile: RuntimeConfig['profile'],
  tools: {
    resolved: ResolvedLive;
    definitions(): LiveTool[];
    hostedTools: HostedTool[];
    connected?(name: string): boolean;
  },
) {
  const { offerTools, needsDispatcher, hostedTools } = tools.resolved;
  if (!offerTools) return { tools: [], hostedTools: [] };
  const hosted = tools.hostedTools.filter((tool) => hostedTools.includes(tool.type));
  return {
    tools: tools
      .definitions()
      .filter(
        (tool) =>
          !needsDispatcher ||
          clientToolAllowed(
            profile,
            tool,
            tools.resolved.readOnlyTools,
            undefined,
            tools.connected?.(tool.name),
          ),
      ),
    hostedTools: hosted,
  };
}

interface ReasoningProvider {
  resolved(): ResolvedLive;
  profile(): RuntimeConfig['profile'];
  adapterId(): string;
  current(): LiveAdapter;
}

export function activeCallModels(
  ready: () => boolean,
  provider: ReasoningProvider,
  selected: () => import('@ovh/core/contracts').LiveVoiceSelection,
  dispatcherOverride: boolean,
) {
  return () => {
    if (!ready()) return {};
    const selectable = supportsReasoningChange(provider, selected);
    const summary = provider.resolved().summary ? summaryModelId(provider.profile()) : undefined;
    return {
      callReasoningApplies: selectable ? ('next-response' as const) : ('next-call' as const),
      ...callReasoning(provider, dispatcherOverride, selectable),
      ...(summary ? { callSummaryModel: summary } : {}),
    };
  };
}

function callReasoning(
  provider: ReasoningProvider,
  dispatcherOverride: boolean,
  selectable: boolean,
): Pick<import('@ovh/core/contracts').LiveSettings, 'callReasoning'> {
  const active = provider.resolved();
  const { connection, delegationSelection, needsDispatcher } = active;
  if (needsDispatcher && dispatcherOverride) return {};
  const usesVoiceModel = !needsDispatcher && !delegationSelection;
  const accepted = provider.current().delegationModel?.();
  const model = needsDispatcher
    ? provider.profile().dispatcher?.model
    : accepted === null
      ? undefined
      : (accepted ?? delegationSelection?.model ?? connection.model);
  return model
    ? {
        callReasoning: {
          model,
          ...(usesVoiceModel ? { usesVoiceModel: true } : {}),
          ...(selectable ? { selectable: true } : {}),
        },
      }
    : {};
}

function supportsReasoningChange(
  provider: ReasoningProvider,
  selected: () => import('@ovh/core/contracts').LiveVoiceSelection,
) {
  const active = provider.resolved();
  if (!active.delegationUpdate || !provider.current().updateDelegation) return false;
  return matchesVoice(liveVoice(provider.adapterId(), active), selected());
}
