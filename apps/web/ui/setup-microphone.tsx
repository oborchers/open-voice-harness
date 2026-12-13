import { useEffect, useRef, useState } from 'react';
import type { SetupResult } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';

function microphoneError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return 'Microphone access was blocked. Allow it in your browser’s site settings, then try again.';
    if (error.name === 'NotFoundError')
      return 'No microphone was found. Connect a microphone, then try again.';
  }
  return 'The microphone could not start. Check your device and browser permissions, then try again.';
}

function useMicrophone(env: BrowserEnv) {
  const current = useRef<AbortController>(null);
  const [status, setStatus] = useState<'idle' | 'pending' | 'testing'>('idle');
  const [error, setError] = useState<string>();
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const stop = () => current.current?.abort();
    const unlisten = env.onPageHide(stop);
    return () => {
      stop();
      unlisten();
    };
  }, [env]);

  const test = async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setError(undefined);
    setStatus('pending');
    try {
      const meter = await env.microphoneMeter(controller.signal);
      if (controller.signal.aborted) return;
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
  return { status, error, level, test, stop: () => current.current?.abort() };
}

export function SetupMicrophone({
  env,
  result,
  next,
  skip,
}: {
  env: BrowserEnv;
  result: SetupResult | undefined;
  next: () => void;
  skip: () => void;
}) {
  const { status, error, level, test, stop } = useMicrophone(env);
  return (
    <>
      <p className="mb-2 text-sm font-medium text-accent">
        {result?.store === 'env'
          ? 'API key verified. Using the server environment.'
          : result
            ? 'API key verified and saved.'
            : 'API key verified.'}
      </p>
      {result?.warning && <p className="mb-3 text-sm text-warn">{result.warning}</p>}
      <p className="mb-5 text-muted">Speak normally and check that the input level moves.</p>
      <div className="space-y-2 rounded-xl border border-line bg-raise px-4 py-4">
        <p id="setup-input-level" className="text-sm font-medium">
          Input level
        </p>
        <div
          role="meter"
          aria-labelledby="setup-input-level"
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
      {error && (
        <p role="alert" className="mt-4 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="mt-6 flex flex-wrap justify-between gap-3">
        {status !== 'testing' && (
          <Button onClick={() => void test()} disabled={status === 'pending'}>
            {error ? 'Try microphone again' : 'Test microphone'}
          </Button>
        )}
        {error && (
          <Button variant="ghost" onClick={skip}>
            Skip for now
          </Button>
        )}
        <Button
          className="ml-auto"
          variant="primary"
          disabled={status !== 'testing'}
          onClick={() => {
            stop();
            next();
          }}
        >
          Continue
        </Button>
      </div>
    </>
  );
}
