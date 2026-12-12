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
} from '@ovh/core/contracts';
import {
  FakeLive,
  GeminiLive,
  GeminiBudget,
  GptLive,
  GptWebRtc,
  webRtcSession,
  webRtcIdleTimeout,
  gptLiveCapabilities,
  liveSettingsCatalog,
} from '@ovh/live';
import { VoiceRelay } from '../ingress/audio';
import { LastClient } from '../ingress/lease';
import { geminiSockets, providerSockets, scheduler } from '../platform/provider';
import { clock, digest, newToken } from '../platform/runtime';
import { providerWebRtc } from '../platform/webrtc';
import type { ClientDispatcherPorts } from '@ovh/live';
import { clientToolAllowed } from './client-policy';

export function liveAdapter(
  config: RuntimeConfig,
  sockets?: LiveSocketFactory,
  rtc?: WebRtcProvider,
  key?: () => Promise<string>,
  options: { client?: ClientDispatcherPorts | undefined; geminiBudget?: GeminiBudget } = {},
): LiveAdapter {
  const profile = config.profile;
  const name = profile.live?.adapter ?? profile.adapter;
  if (name === 'fake') return new FakeLive();
  validateDetection(profile);
  if (name === 'gemini-live')
    return experimentalGemini(profile, sockets, key, options.geminiBudget);
  if (name !== 'gpt-live') throw new Error('Unknown Live adapter');
  if (profile.live?.transport && !['websocket', 'webrtc'].includes(profile.live.transport))
    throw new Error('Unknown audio transport');
  validateGptProfile(profile);
  return configuredLive(profile, sockets, rtc, key, options.client);
}
function validateGptProfile(profile: RuntimeConfig['profile']): void {
  const dispatcherModel = profile.dispatcher_model ?? profile.backend_model;
  if (
    !profile.model ||
    !profile.voice ||
    (profile.live?.delegation !== 'client' && !dispatcherModel) ||
    !profile.prompt
  )
    throw new Error(
      'Live profile requires model, voice, dispatcher_model (or backend_model) and prompt',
    );
}
function experimentalGemini(
  profile: RuntimeConfig['profile'],
  sockets?: LiveSocketFactory,
  key?: () => Promise<string>,
  budget?: GeminiBudget,
): LiveAdapter {
  if (profile.live?.transport !== 'websocket' || !profile.prompt || profile.live.delegation)
    throw new Error('Experimental Gemini requires websocket, a prompt and no delegation');
  return new GeminiLive(
    sockets ?? geminiSockets(key ?? profile.api_key_env ?? 'GEMINI_API_KEY'),
    scheduler,
    budget,
  );
}
function configuredLive(
  profile: RuntimeConfig['profile'],
  sockets?: LiveSocketFactory,
  rtc?: WebRtcProvider,
  key?: () => Promise<string>,
  client?: ClientDispatcherPorts,
): LiveAdapter {
  if ((profile.live?.transport ?? 'webrtc') === 'webrtc') {
    webRtcIdleTimeout(profile.idle);
    return new GptWebRtc(
      rtc ?? providerWebRtc(key ?? profile.api_key_env ?? 'OPENAI_API_KEY', webRtcSession),
      scheduler,
      digest,
      (profile.recovery?.renewalMinSeconds ?? 5) * 1000,
      rtcOptions(profile, client),
    );
  }
  return new GptLive(
    sockets ?? providerSockets(key ?? profile.api_key_env ?? 'OPENAI_API_KEY'),
    scheduler,
    {
      ...gptLiveCapabilities,
      ...(profile.live?.contextLimit === undefined
        ? {}
        : { contextLimit: profile.live.contextLimit }),
    },
    client,
  );
}
export function voiceRelay(
  store: Store,
  sessionId: SessionId,
  config: RuntimeConfig,
  live: LiveAdapter,
  tools: {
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
  const dispatcherModel = config.profile.dispatcher_model ?? config.profile.backend_model;
  return new VoiceRelay({
    store,
    sessionId,
    live,
    lease: new LastClient(),
    profile: config.profile,
    earconAssets: tools.earconAssets,
    scheduler,
    digest,
    token: newToken,
    summary:
      live.capabilities.contextInjection === 'unsupported'
        ? undefined
        : conversationSummary(store, sessionId, config.profile, undefined, tools.summaryKey),
    ...(tools.attention && live.capabilities.contextInjection !== 'unsupported'
      ? { attention: tools.attention }
      : {}),
    ...(tools.endSession ? { endSession: tools.endSession } : {}),
    ...(tools.callState ? { callState: tools.callState } : {}),
    input: () => ({
      instructions: profileText(
        live.capabilities.contextInjection === 'unsupported'
          ? (config.profile.prompt ?? '')
          : `${config.profile.prompt ?? ''}\n${config.profile.strings['backchannel_instructions'] ?? ''}\n${config.profile.strings['agent_task_instructions'] ?? ''}\n${tools.prompt ?? ''}\n${clock.now()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      ),
      providerGen: 0,
      history: [],
      ...voiceToolCatalog(config.profile, tools),
      ...(config.profile.model ? { model: config.profile.model } : {}),
      ...(config.profile.voice ? { voice: config.profile.voice } : {}),
      ...(dispatcherModel ? { backendModel: dispatcherModel } : {}),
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
  tools: { definitions(): LiveTool[]; hostedTools: HostedTool[] },
) {
  if (profile.live?.adapter === 'gemini-live') return { tools: [], hostedTools: [] };
  const client = profile.live?.delegation === 'client';
  return {
    tools: tools.definitions().filter((tool) => !client || clientToolAllowed(profile, tool.name)),
    hostedTools: client ? [] : tools.hostedTools,
    ...(profile.live?.confirmationTimeoutSeconds === undefined
      ? {}
      : { confirmationTimeoutSeconds: profile.live.confirmationTimeoutSeconds }),
    ...(profile.live?.delegation ? { delegation: profile.live.delegation } : {}),
  };
}

function rtcOptions(profile: RuntimeConfig['profile'], client?: ClientDispatcherPorts) {
  return {
    ...(profile.live?.contextLimit === undefined
      ? {}
      : { contextLimit: profile.live.contextLimit }),
    ...(client ? { client } : {}),
  };
}

function validateDetection(profile: RuntimeConfig['profile']): void {
  const name = profile.live?.adapter ?? profile.adapter;
  const catalog = liveSettingsCatalog.find((item) => item.adapter === name);
  if (
    profile.live?.interruptionSource &&
    !catalog?.interruptionSources?.includes(profile.live.interruptionSource)
  )
    throw new Error('Unsupported interruption source');
  for (const key of [
    'startSensitivity',
    'endSensitivity',
    'prefixPaddingMs',
    'silenceDurationMs',
  ] as const)
    if (profile.live?.[key] !== undefined && !catalog?.detectionSettings?.includes(key))
      throw new Error('Unsupported speech detection setting');
}
