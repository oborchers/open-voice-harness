import { gptConnectionOptions } from './adapter-settings';
import type { IdleConfig, LiveCapabilities, LiveConnect } from '@ovh/core/contracts';
import { gptLiveCapabilities } from './gpt-live';
import { voiceOutput } from './protocol';
import { startupContext } from './gpt-context';
import { webRtcClient } from './gpt-recording';

export const webRtcStandbyUsdPerMinute = 0.02;
export const webRtcCapabilities: LiveCapabilities = {
  ...gptLiveCapabilities,
  protocolRevision: 'live.webrtc.2026-12-11',
  idleCapabilities: {
    ...gptLiveCapabilities.idleCapabilities!,
    standby: 'supported',
    standbyBilling: { currency: 'USD', perMinute: webRtcStandbyUsdPerMinute, roundingSeconds: 1 },
    standbyTimeoutSeconds: { min: 5, max: 60 },
    speechWake: 'supported',
    messageWake: 'unverified',
    microphoneRequired: true,
    initializationSeconds: 15,
  },
};

export function webRtcSession(
  input: LiveConnect,
  session = startupContext(input, gptLiveCapabilities.contextLimit!).event.session,
): object {
  const startup = { ...session };
  delete startup.audio;
  const timeout = webRtcIdleTimeout(input.idle);
  const standby = (input.idle?.policy ?? 'active') !== 'active';
  const { wakeThreshold } = gptConnectionOptions(input.options);
  return {
    ...startup,
    ...(input.voice ? { audio: voiceOutput(input.voice) } : {}),
    client: webRtcClient,
    ...(standby ? { idle_timeout_s: timeout } : {}),
    ...(standby || wakeThreshold !== undefined
      ? {
          wake_policy: {
            type: 'speech',
            ...(wakeThreshold === undefined ? {} : { vad_threshold: wakeThreshold }),
          },
        }
      : {}),
  };
}
export function webRtcIdleTimeout(idle?: IdleConfig): number {
  const timeout = idle?.standbyAfterSeconds ?? 5;
  if (
    !Number.isInteger(timeout) ||
    timeout < 5 ||
    timeout > 60 ||
    timeout >= (idle?.closeAfterSeconds ?? 15)
  )
    throw new Error('WebRTC standby timeout must be 5 to 60 seconds and below closeAfterSeconds');
  return timeout;
}
