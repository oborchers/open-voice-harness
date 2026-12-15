import type { PlayerConfig } from '@ovh/core/contracts';

/** Resolve only the active capture and routed output. Never expose device metadata. */
export function duckingDecision(
  config: PlayerConfig['ducking'],
  settings: MediaTrackSettings | undefined,
  devices: readonly MediaDeviceInfo[],
  outputSink = '',
) {
  const policy = config?.devices ?? 'same_group';
  const input = devices.find(
    (device) => device.kind === 'audioinput' && device.deviceId === settings?.deviceId,
  );
  const output = routedOutput(devices, outputSink);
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

function routedOutput(devices: readonly MediaDeviceInfo[], sink: string) {
  const outputs = devices.filter((device) => device.kind === 'audiooutput');
  if (sink) return outputs.find((device) => device.deviceId === sink);
  return outputs.find((device) => device.deviceId === 'default') ?? outputs[0];
}
