import type { PlayerConfig } from '@ovh/core/contracts';

/** Resolve only the active capture and OS-default output. Never expose device metadata. */
export function duckingDecision(
  config: PlayerConfig['ducking'],
  settings: MediaTrackSettings | undefined,
  devices: readonly MediaDeviceInfo[],
) {
  const policy = config?.devices ?? 'same_group';
  const input = devices.find(
    (device) => device.kind === 'audioinput' && device.deviceId === settings?.deviceId,
  );
  const output =
    devices.find((device) => device.kind === 'audiooutput' && device.deviceId === 'default') ??
    devices.find((device) => device.kind === 'audiooutput');
  const inputGroup = settings?.groupId || input?.groupId;
  const reason =
    !inputGroup || !output?.groupId
      ? 'unknown'
      : inputGroup === output.groupId
        ? 'same_group'
        : 'different_group';
  return {
    duckingDevices: policy,
    duckingAllowed:
      config?.enabled !== false &&
      policy !== 'nowhere' &&
      (policy === 'everywhere' || reason !== 'different_group'),
    duckingDeviceReason: reason,
  } as const;
}
