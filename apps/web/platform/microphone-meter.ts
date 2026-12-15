import { deviceEnvironment, type DeviceEnvironment } from './device';

export interface MicrophoneMeter {
  deviceId?: string;
  level(): number;
}

export async function microphoneMeter(
  signal: AbortSignal,
  device: Pick<DeviceEnvironment, 'context' | 'microphone'> = deviceEnvironment,
  deviceId?: string,
): Promise<MicrophoneMeter> {
  signal.throwIfAborted();
  const context = device.context();
  let stream: MediaStream | undefined;
  let closed = false;
  const stop = (capture: MediaStream) => capture.getTracks().forEach((track) => track.stop());
  const close = () => {
    if (closed) return;
    closed = true;
    if (stream) stop(stream);
    void context.close().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    // Start both in the same tap for browsers that restrict audio outside a gesture.
    const capture = device.microphone(deviceId).then((incoming) => {
      stream = incoming;
      if (closed) stop(incoming);
      return incoming;
    });
    const [input] = await Promise.all([capture, context.resume()]);
    signal.throwIfAborted();
    const source = context.createMediaStreamSource(input);
    const analyser = context.createAnalyser();
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const actualDevice = input.getAudioTracks()[0]?.getSettings().deviceId;
    return {
      ...(actualDevice ? { deviceId: actualDevice } : {}),
      level() {
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        return Math.min(1, peak);
      },
    };
  } catch (error) {
    signal.removeEventListener('abort', close);
    close();
    throw error;
  }
}
