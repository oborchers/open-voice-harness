import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { microphoneKey } from '../platform/microphones';

function microphoneError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return 'Microphone access was blocked. Allow it in your browser’s site settings, then try again.';
    if (error.name === 'NotFoundError')
      return 'No microphone was found. Connect a microphone, then try again.';
  }
  return 'The microphone could not start. Check your device and browser permissions, then try again.';
}

export function useMicrophoneTest(env: BrowserEnv) {
  const current = useRef<AbortController>(null);
  const [status, setStatus] = useState<'idle' | 'pending' | 'testing'>('idle');
  const [error, setError] = useState<string>();
  const [level, setLevel] = useState(0);
  const [usingDefault, setUsingDefault] = useState(false);
  const stop = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setStatus('idle');
    setLevel(0);
    setUsingDefault(false);
  }, []);
  useEffect(() => {
    const unlisten = env.onPageHide(stop, true);
    return () => {
      current.current?.abort();
      unlisten();
    };
  }, [env, stop]);

  const test = async () => {
    stop();
    const controller = new AbortController();
    current.current = controller;
    setError(undefined);
    setStatus('pending');
    const selected = env.stored(microphoneKey);
    try {
      const meter = await env.microphoneMeter(controller.signal);
      if (controller.signal.aborted) return;
      setUsingDefault(Boolean(selected && meter.deviceId && meter.deviceId !== selected));
      setStatus('testing');
      const stop = env.every(100, () => setLevel(meter.level()));
      controller.signal.addEventListener('abort', stop, { once: true });
    } catch (failure) {
      if (controller.signal.aborted) return;
      controller.abort();
      setStatus('idle');
      setError(microphoneError(failure));
    }
  };
  return { status, error, level, usingDefault, test, stop };
}

export function InputLevel({
  status,
  level,
}: Pick<ReturnType<typeof useMicrophoneTest>, 'status' | 'level'>) {
  const id = useId();
  return (
    <div className="space-y-2 rounded-xl border border-line bg-raise px-4 py-4">
      <p id={id} className="text-sm font-medium">
        Input level
      </p>
      <div
        role="meter"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        className="h-2 overflow-hidden rounded-full bg-soft"
      >
        <div className="h-full rounded-full bg-accent" style={{ width: `${level * 100}%` }} />
      </div>
      <p role="status" className="text-sm text-muted">
        {status === 'idle'
          ? 'Microphone off'
          : status === 'pending'
            ? 'Allow microphone access in your browser.'
            : 'Microphone on'}
      </p>
    </div>
  );
}
