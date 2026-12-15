export const audioOutputKey = 'ovh.audio-output';

type AudioSink = (AudioContext | HTMLAudioElement) & {
  sinkId?: string | { type: 'none' };
  setSinkId?(id: string): Promise<void>;
};

export function canRouteAudio(): boolean {
  return (
    typeof AudioContext !== 'undefined' &&
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in AudioContext.prototype &&
    'setSinkId' in HTMLMediaElement.prototype
  );
}

/** Return the actual route, including the browser default when a saved sink cannot be used. */
export async function routeAudio(sink: AudioSink, requested: string): Promise<string> {
  const current = () => (typeof sink.sinkId === 'string' ? sink.sinkId : '');
  if (!sink.setSinkId) return current();
  try {
    await sink.setSinkId(requested);
    return requested;
  } catch {
    // The device may have disappeared or the browser may refuse access to it.
    if (!requested) return current();
    try {
      await sink.setSinkId('');
      return '';
    } catch {
      return current();
    }
  }
}

export function audioOutputs(navigator: Navigator) {
  return {
    supported: canRouteAudio,
    async list(this: void) {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter(
        ({ kind, deviceId }) => kind === 'audiooutput' && deviceId !== '' && deviceId !== 'default',
      );
    },
  };
}

export async function localOutputTest(
  context: AudioContext,
  requested: string,
  signal: AbortSignal,
  routed: (sink: string) => void,
): Promise<void> {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void context.close().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const [sink] = await Promise.all([routeAudio(context, requested), context.resume()]);
    signal.throwIfAborted();
    routed(sink);
    await testTone(context, signal);
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

function testTone(context: AudioContext, signal: AbortSignal): Promise<void> {
  const tone = context.createOscillator();
  const gain = context.createGain();
  const now = context.currentTime;
  tone.frequency.value = 440;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(0.08, now + 0.06);
  gain.gain.setValueAtTime(0.08, now + 0.35);
  gain.gain.linearRampToValueAtTime(0, now + 0.5);
  tone.connect(gain).connect(context.destination);
  return new Promise((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done);
      tone.onended = null;
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
    tone.onended = done;
    tone.start(now);
    tone.stop(now + 0.5);
  });
}
