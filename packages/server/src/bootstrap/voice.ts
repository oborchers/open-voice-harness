import { conversationSummary } from './summary';
import { profileText } from '@ovh/core';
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
import { instructionCore, instructionReader, planLiveInstructions } from './live-instructions';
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
    instructions(): ReturnType<typeof instructionSources>;
    startCall(): void;
    finishCall?(): void;
    attention?: AttentionSignal;
    endSession?: () => void;
    expireVoiceMessages?: () => void;
    callState?: (active: boolean) => void;
    backgroundWork?: () => boolean;
    hearingCapture?: import('@ovh/core/contracts').HearingCapture | undefined;
    summarySecrets: SlotResolver;
    timers?: Scheduler | undefined;
    spend?: LiveSpend | undefined;
    earconAssets?: RuntimeConfig['profile']['earcon_assets'];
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
      : conversationSummary(store, sessionId, config.profile, undefined, tools.summarySecrets),
    ...voiceHooks(tools),
    input: () => {
      const available = catalog();
      const timestamp = resolved.summary
        ? `${clock.now()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`
        : undefined;
      const plan = planLiveInstructions(
        instructionCore(loaded, timestamp),
        tools.instructions(),
        resolved,
        available,
      );
      return {
        instructions: profileText(plan.instructions),
        providerGen: 0,
        history: [],
        ...(tools.language ? { language: tools.language } : {}),
        ...resolved.connection,
        ...available,
        tools: available.tools.filter(
          ({ name }) => name !== instructionReader || plan.delivery === 'reference',
        ),
        ...(plan.instructionOverflow
          ? { instructionOverflow: profileText(plan.instructionOverflow) }
          : {}),
        ...(plan.backendInstructions
          ? { backendInstructions: profileText(plan.backendInstructions) }
          : {}),
      };
    },
  });
}

function voiceHooks(
  tools: Pick<
    RelayOptions,
    'attention' | 'endSession' | 'expireVoiceMessages' | 'callState' | 'backgroundWork'
  >,
) {
  const { attention, endSession, expireVoiceMessages, callState, backgroundWork } = tools;
  return {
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
  tools: { resolved: ResolvedLive; definitions(): LiveTool[]; hostedTools: HostedTool[] },
) {
  const { offerTools, needsDispatcher, hostedTools } = tools.resolved;
  if (!offerTools) return { tools: [], hostedTools: [] };
  const hosted = tools.hostedTools.filter((tool) => hostedTools.includes(tool.type));
  return {
    tools: tools
      .definitions()
      .filter(
        (tool) =>
          !needsDispatcher || clientToolAllowed(profile, tool, tools.resolved.readOnlyTools),
      ),
    hostedTools: hosted,
  };
}

interface ReasoningProvider {
  resolved(): ResolvedLive;
  profile(): RuntimeConfig['profile'];
  adapterId(): string;
}

export function activeCallReasoning(
  active: () => boolean,
  provider: ReasoningProvider,
  selected: () => string | undefined,
  dispatcherOverride: boolean,
) {
  return () => (active() ? callReasoning(provider, selected(), dispatcherOverride) : undefined);
}

function callReasoning(
  provider: ReasoningProvider,
  selected: string | undefined,
  dispatcherOverride: boolean,
): import('@ovh/core/contracts').LiveSettings['callReasoning'] {
  const { connection, delegationSelection, needsDispatcher } = provider.resolved();
  if (needsDispatcher && dispatcherOverride) return undefined;
  const usesVoiceModel = !needsDispatcher && !delegationSelection;
  const model = needsDispatcher
    ? provider.profile().dispatcher?.model
    : (delegationSelection?.model ?? connection.model);
  return model
    ? {
        model,
        ...(usesVoiceModel ? { usesVoiceModel: true } : {}),
        ...(delegationSelection && provider.adapterId() === selected ? { selectable: true } : {}),
      }
    : undefined;
}
