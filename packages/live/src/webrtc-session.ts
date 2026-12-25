import { gptConnectionOptions } from './adapter-settings';
import type { IdleConfig, LiveConnect } from '@ovh/core/contracts';
import { gptLiveCapabilities } from './gpt-capabilities';
import { startupContext } from './gpt-context';
import { webRtcClient } from './gpt-recording';

export function webRtcSession(
  input: LiveConnect,
  session = startupContext(input, gptLiveCapabilities.contextLimit!).event.session,
): object {
  const timeout = webRtcIdleTimeout(input.idle);
  const standby = (input.idle?.policy ?? 'active') !== 'active';
  const { wakeThreshold } = gptConnectionOptions(input.options);
  return {
    ...session,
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
