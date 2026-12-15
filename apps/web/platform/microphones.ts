export const microphoneKey = 'ovh.microphone';

export async function captureMicrophone(
  media: Pick<MediaDevices, 'getUserMedia'>,
  deviceId?: string,
): Promise<MediaStream> {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (deviceId) {
    try {
      return await media.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !['NotFoundError', 'OverconstrainedError'].includes(error.name)
      )
        throw error;
    }
  }
  return media.getUserMedia({ audio });
}

export function microphoneDevices(navigator: Navigator) {
  const list = async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(
      ({ kind, deviceId }) => kind === 'audioinput' && deviceId !== '' && deviceId !== 'default',
    );
  };
  return {
    list,
    async allow() {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      try {
        return await list();
      } finally {
        stream.getTracks().forEach((track) => track.stop());
      }
    },
    watch(this: void, changed: () => void) {
      navigator.mediaDevices?.addEventListener('devicechange', changed);
      return () => navigator.mediaDevices?.removeEventListener('devicechange', changed);
    },
  };
}
