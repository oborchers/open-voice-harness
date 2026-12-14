import { endRunningCall } from '../platform/call-control';
import { environment } from '../platform/runtime';
import { configuration, type LaunchOptions } from './configuration';

export function endCall(options: LaunchOptions) {
  const { config, home } = configuration(options);
  const name = config.values.auth.token_env;
  return endRunningCall(
    home,
    environment('OVH_CALL_TOKEN') ?? (name ? environment(name) : undefined),
  );
}
