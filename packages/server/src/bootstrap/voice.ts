import { conversationSummary } from './summary';
import { profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  LiveAdapter,
  AttentionSignal,
  LiveSocketFactory,
  RuntimeConfig,
  SessionId,
  LiveTool,
  HostedTool,
  WebRtcProvider,
  ClientDispatcherPorts,
  SlotResolver,
  Scheduler,
  ResolvedLive,
  SelectedLive,
} from '@ovh/core/contracts';
import { VoiceRelay } from '../ingress/audio';
import type { LiveSpend } from '../ingress/voice-limits';
import { LastClient } from '../ingress/lease';
import { liveHttp, liveSockets, scheduler } from '../platform/provider';
import { clock, digest, newToken } from '../platform/runtime';
import { clientToolAllowed } from './client-policy';

export function liveAdapter(
  selection: SelectedLive,
  overrides: {
    sockets?: LiveSocketFactory | undefined;
    webRtc?: WebRtcProvider | undefined;
    secret: SlotResolver;
    timers?: Scheduler | undefined;
    dispatcher?: ClientDispatcherPorts | undefined;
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
  });
}

export function voiceRelay(
  store: Store,
  sessionId: SessionId,
  config: RuntimeConfig,
  live: LiveAdapter,
  tools: {
    resolved: ResolvedLive;
    language?: string | undefined;
    definitions(): LiveTool[];
    hostedTools: HostedTool[];
    prompt?: string;
    attention?: AttentionSignal;
    endSession?: () => void;
    expireVoiceMessages?: () => void;
    callState?: (active: boolean) => void;
    hearingCapture?: import('@ovh/core/contracts').HearingCapture | undefined;
    summarySecrets: SlotResolver;
    timers?: Scheduler | undefined;
    spend?: LiveSpend | undefined;
    earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  },
) {
  const { resolved } = tools;
  const promptParts = [
    config.profile.strings['backchannel_instructions'],
    config.profile.strings['agent_task_instructions'],
    tools.prompt,
  ];
  const prompt = [config.profile.prompt, ...promptParts].join('\n');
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
    recordingProfile: recordingProfile(config.profile, prompt),
    token: newToken,
    summary: !resolved.summary
      ? undefined
      : conversationSummary(store, sessionId, config.profile, undefined, tools.summarySecrets),
    ...(tools.attention && resolved.summary ? { attention: tools.attention } : {}),
    ...(tools.endSession ? { endSession: tools.endSession } : {}),
    ...(tools.expireVoiceMessages ? { expireVoiceMessages: tools.expireVoiceMessages } : {}),
    ...(tools.callState ? { callState: tools.callState } : {}),
    input: () => ({
      instructions: profileText(
        !resolved.summary
          ? (config.profile.prompt ?? '')
          : `${prompt}\n${clock.now()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      ),
      providerGen: 0,
      history: [],
      ...(tools.language ? { language: tools.language } : {}),
      ...resolved.connection,
      ...voiceToolCatalog(config.profile, tools),
      ...(config.profile.backend_prompt
        ? {
            backendInstructions: profileText(
              [config.profile.backend_prompt, ...promptParts].join('\n'),
            ),
          }
        : {}),
    }),
  });
}

function recordingProfile(profile: RuntimeConfig['profile'], prompt: string) {
  const adapter = profile.live.adapter;
  return JSON.stringify({
    prompt,
    adapter,
    credentials: profile.live.adapters?.[adapter ?? '']?.secrets,
    secretStore: profile.secret_store,
  });
}

function voiceToolCatalog(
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
