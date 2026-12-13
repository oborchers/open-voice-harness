import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { SetupResult, SetupStatus } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { SetupProgress } from '../platform/browser';
import { Button } from './button';
import { useTheme, type Ports } from './hooks';
import { SetupFrame } from './setup-frame';
import { SetupKey } from './setup-key';
import { SetupMicrophone } from './setup-microphone';
import { SetupProviders, type SetupProvider } from './setup-provider';
import { ApiKeys } from './settings/api-keys';
import { pathOf } from './settings/pages';

export type Theme = ReturnType<typeof useTheme>;

function ProviderSteps({
  providers,
  api,
  saved,
  theme,
}: {
  providers: SetupProvider[];
  api: Ports['api'];
  saved: (result: SetupResult) => void;
  theme: Theme;
}) {
  const [selected, select] = useState(providers[0]!.id);
  const [keyStep, setKeyStep] = useState(false);
  const provider = providers.find(({ id }) => id === selected)!;

  if (keyStep)
    return (
      <SetupFrame title="Connect your API key" step={1} theme={theme}>
        <SetupKey api={api} provider={provider} back={() => setKeyStep(false)} next={saved} />
      </SetupFrame>
    );
  return (
    <SetupFrame title="Choose a voice provider" step={0} theme={theme}>
      <SetupProviders
        providers={providers}
        selected={selected}
        select={select}
        next={() => setKeyStep(true)}
      />
    </SetupFrame>
  );
}

function useSetupStatus(api: Ports['api']) {
  const [status, setStatus] = useState<SetupStatus>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void api.setupStatus().then(
      (next) => {
        if (current) setStatus(next);
      },
      (failure: unknown) => {
        if (!current) return;
        // The workspace already owns sign-in and access feedback for restricted sessions.
        if (failure instanceof ApiError && [401, 403, 404].includes(failure.status))
          setStatus({ status: 'ready' });
        else setError(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, attempt]);
  return {
    status,
    setStatus,
    error,
    retry: () => {
      setError(false);
      setAttempt(attempt + 1);
    },
  };
}

function SetupStatusScreen({
  required,
  error,
  retry,
  theme,
}: {
  required: boolean;
  error: boolean;
  retry: () => void;
  theme: Theme;
}) {
  if (required)
    return (
      <SetupFrame title="Setup required" theme={theme}>
        <p className="text-muted">
          Open the server’s local address to set up a new profile. For an existing profile, check
          its configured key.
        </p>
        <a
          href="/settings/api-keys"
          className="mt-4 inline-block text-sm font-medium text-accent underline"
        >
          API keys
        </a>
      </SetupFrame>
    );
  return (
    <SetupFrame title="Set up Open Voice Harness" theme={theme}>
      <p role="status" className="text-muted">
        {error ? '' : 'Checking setup…'}
      </p>
      {error && (
        <>
          <p role="alert" className="mb-4 text-bad">
            Setup status is unavailable. Check that the server is running, then try again.
          </p>
          <Button onClick={retry}>Try again</Button>
        </>
      )}
    </SetupFrame>
  );
}

export function SetupGate({
  ports,
  workspace,
}: {
  ports: Ports;
  workspace: (firstCall: boolean, theme: Theme, finish: () => void) => ReactNode;
}) {
  const theme = useTheme(ports);
  const { api, env } = ports;
  const { status, setStatus, error, retry } = useSetupStatus(api);
  useEffect(() => {
    if (status?.preloadVoiceDetector && env.route.path() === '/') ports.warmVoiceDetector?.();
  }, [status, env, ports]);
  const [progress, setProgress] = useState(() => env.readSetupProgress());
  const [result, setResult] = useState<SetupResult>();
  const update = useCallback(
    (step?: SetupProgress) => {
      env.writeSetupProgress(step);
      setProgress(step);
    },
    [env],
  );
  const finish = useCallback(() => update(), [update]);

  // A missing key must stay repairable while the profile is not ready to talk.
  if (status && status.status !== 'ready' && ports.env.route.path() === pathOf('api-keys'))
    return (
      <SetupFrame title="API keys" theme={theme}>
        <ApiKeys api={api} />
        <a href="/" className="mt-4 inline-block text-sm font-medium text-accent underline">
          Back to setup
        </a>
      </SetupFrame>
    );
  if (status?.status === 'ready') {
    if (progress === 'microphone')
      return (
        <SetupFrame title="Test your microphone" step={2} theme={theme}>
          <SetupMicrophone env={env} result={result} next={() => update('call')} skip={finish} />
        </SetupFrame>
      );
    return workspace(progress === 'call', theme, finish);
  }
  if (status?.providers?.length)
    return (
      <ProviderSteps
        providers={status.providers}
        api={api}
        saved={(saved) => {
          setResult(saved);
          update('microphone');
          setStatus({ status: 'ready' });
        }}
        theme={theme}
      />
    );
  return (
    <SetupStatusScreen
      required={status?.status === 'setup_required'}
      error={error}
      retry={retry}
      theme={theme}
    />
  );
}
