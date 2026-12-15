import { useEffect, useRef } from 'react';
import type { SetupResult } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { InputLevel, useMicrophoneTest } from './microphone-test';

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
  const { status, error, level, test, stop } = useMicrophoneTest(env);
  const nextButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (status === 'testing') nextButton.current?.focus();
  }, [status]);
  return (
    <>
      <p className="mb-2 text-sm font-medium text-accent">
        {result?.store === 'env'
          ? 'API key verified. Using the server environment.'
          : result
            ? 'API key verified and saved.'
            : 'Voice connection settings are saved.'}
      </p>
      {result?.warning && <p className="mb-3 text-sm text-warn">{result.warning}</p>}
      <p className="mb-5 text-muted">
        Speak normally and check that the input level moves. This test stays on your device.
      </p>
      <InputLevel level={level} status={status} />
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
        <Button variant="ghost" onClick={skip}>
          Skip voice test
        </Button>
        <Button
          ref={nextButton}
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
