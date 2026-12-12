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
  LiveSecret,
  ResolvedLive,
  SelectedLive,
} from '@ovh/core/contracts';
import { VoiceRelay } from '../ingress/audio';
import { LastClient } from '../ingress/lease';
import { liveHttp, liveSockets, scheduler } from '../platform/provider';
import { clock, digest, newToken } from '../platform/runtime';
import { clientToolAllowed } from './client-policy';

export function liveAdapter(
  selection: SelectedLive,
  overrides: {
    sockets?: LiveSocketFactory | undefined;
    webRtc?: WebRtcProvider | undefined;
    key(defaultEnv: string | undefined): LiveSecret;
    dispatcher?: ClientDispatcherPorts | undefined;
  },
): LiveAdapter {
  return selection.create({
    scheduler,
    digest,
    socket: (options) => overrides.sockets ?? liveSockets(options),
    http: liveHttp,
    secret(slot) {
      const environmentName = selection.descriptor.secrets.find(
        (secret) => secret.slot === slot,
      )?.defaultEnv;
      return overrides.key(environmentName);
    },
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
    definitions(): LiveTool[];
    hostedTools: HostedTool[];
    prompt?: string;
    attention?: AttentionSignal;
    endSession?: () => void;
    callState?: (active: boolean) => void;
    summaryKey?: () => Promise<string>;
    earconAssets?: RuntimeConfig['profile']['earcon_assets'];
  },
) {
  const { resolved } = tools;
  return new VoiceRelay({
    store,
    sessionId,
    live,
    resolved,
    lease: new LastClient(),
    profile: config.profile,
    earconAssets: tools.earconAssets,
    scheduler,
    digest,
    token: newToken,
    summary: !resolved.summary
      ? undefined
      : conversationSummary(store, sessionId, config.profile, undefined, tools.summaryKey),
    ...(tools.attention && resolved.summary ? { attention: tools.attention } : {}),
    ...(tools.endSession ? { endSession: tools.endSession } : {}),
    ...(tools.callState ? { callState: tools.callState } : {}),
    input: () => ({
      instructions: profileText(
        !resolved.summary
          ? (config.profile.prompt ?? '')
          : `${config.profile.prompt ?? ''}\n${config.profile.strings['backchannel_instructions'] ?? ''}\n${config.profile.strings['agent_task_instructions'] ?? ''}\n${tools.prompt ?? ''}\n${clock.now()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      ),
      providerGen: 0,
      history: [],
      ...resolved.connection,
      ...voiceToolCatalog(config.profile, tools),
      ...(config.profile.backend_prompt
        ? {
            backendInstructions: profileText(
              `${config.profile.backend_prompt ?? ''}\n${config.profile.strings['backchannel_instructions'] ?? ''}\n${config.profile.strings['agent_task_instructions'] ?? ''}\n${tools.prompt ?? ''}`,
            ),
          }
        : {}),
    }),
  });
}

function voiceToolCatalog(
  profile: RuntimeConfig['profile'],
  tools: { resolved: ResolvedLive; definitions(): LiveTool[]; hostedTools: HostedTool[] },
) {
  const { offerTools, needsDispatcher, hostedTools } = tools.resolved;
  if (!offerTools) return { tools: [], hostedTools: [] };
  return {
    tools: tools
      .definitions()
      .filter((tool) => !needsDispatcher || clientToolAllowed(profile, tool.name)),
    hostedTools: tools.hostedTools.filter((tool) => hostedTools.includes(tool.type)),
  };
}
