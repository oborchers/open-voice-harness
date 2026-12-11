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
} from '@ovh/core/contracts';
import { FakeLive, GptLive } from '@ovh/live';
import { VoiceRelay } from '../ingress/audio';
import { LastClient } from '../ingress/lease';
import { providerSockets, scheduler } from '../platform/provider';
import { clock, digest, newToken } from '../platform/runtime';

export function liveAdapter(config: RuntimeConfig, sockets?: LiveSocketFactory): LiveAdapter {
  const profile = config.profile;
  const name = profile.live?.adapter ?? profile.adapter;
  if (name === 'fake') return new FakeLive();
  if (name !== 'gpt-live') throw new Error('Unknown Live adapter');
  if (profile.live?.transport && profile.live.transport !== 'websocket')
    throw new Error('Unknown audio transport');
  if (!profile.model || !profile.voice || !profile.backend_model || !profile.prompt)
    throw new Error('Live profile requires model, voice, backend_model and prompt');
  return new GptLive(
    sockets ?? providerSockets(profile.api_key_env ?? 'OPENAI_API_KEY'),
    scheduler,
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
  },
) {
  return new VoiceRelay({
    store,
    sessionId,
    live,
    lease: new LastClient(),
    profile: config.profile,
    scheduler,
    digest,
    token: newToken,
    ...(tools.attention ? { attention: tools.attention } : {}),
    input: () => ({
      instructions: profileText(
        `${config.profile.prompt ?? ''}\n${config.profile.strings['backchannel_instructions'] ?? ''}\n${tools.prompt ?? ''}\n${clock.now()} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      ),
      providerGen: 0,
      history: [],
      tools: tools.definitions(),
      hostedTools: tools.hostedTools,
      ...(config.profile.model ? { model: config.profile.model } : {}),
      ...(config.profile.voice ? { voice: config.profile.voice } : {}),
      ...(config.profile.backend_model ? { backendModel: config.profile.backend_model } : {}),
      ...(config.profile.backend_prompt
        ? {
            backendInstructions: profileText(
              `${config.profile.backend_prompt ?? ''}\n${config.profile.strings['backchannel_instructions'] ?? ''}\n${tools.prompt ?? ''}`,
            ),
          }
        : {}),
    }),
  });
}
