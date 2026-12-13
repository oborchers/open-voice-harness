import { deviceEnvironment, type DeviceEnvironment } from './device';

export interface MicrophoneMeter {
  level(): number;
}

export async function microphoneMeter(
  signal: AbortSignal,
  device: Pick<DeviceEnvironment, 'context' | 'microphone'> = deviceEnvironment,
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
    const capture = device.microphone().then((incoming) => {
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
    return {
      level() {
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        return Math.min(1, peak);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
