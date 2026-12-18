import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { SetupResult, SetupStatus } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { SetupProgress } from '../platform/browser';
import { Button } from './button';
import { useAuth, useTheme, type Ports } from './hooks';
import { SetupFrame, SetupSignIn } from './setup-frame';
import { SetupKey } from './setup-key';
import { SetupMicrophone } from './setup-microphone';
import { SetupProviders, type SetupProvider } from './setup-provider';
import { ApiKeys } from './settings/api-keys';
import { pathOf } from './settings/pages';
import { isWorkingView } from '../platform/paths';

export type Theme = ReturnType<typeof useTheme>;

function ProviderSteps({
  providers,
  api,
  saved,
  theme,
}: {
  providers: SetupProvider[];
  api: Ports['api'];
  saved: (result?: SetupResult) => void;
  theme: Theme;
}) {
  const [selected, select] = useState(providers[0]!.id);
  const [keyStep, setKeyStep] = useState(false);
  const provider = providers.find(({ id }) => id === selected)!;

  if (keyStep)
    return (
      <SetupFrame title="Connect to your voice provider" step={1} theme={theme}>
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
  const [failure, setFailure] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void api.setupStatus().then(
      (next) => {
        if (current) setStatus(next);
      },
      (error: unknown) => {
        if (current) setFailure(error instanceof ApiError ? error.status : 0);
      },
    );
    return () => {
      current = false;
    };
  }, [api, attempt]);
  return {
    status,
    setStatus,
    failure,
    retry: () => {
      setFailure(undefined);
      setAttempt(attempt + 1);
    },
  };
}

function SetupStatusScreen({
  required,
  failure,
  retry,
  theme,
  ports,
}: {
  required: boolean;
  failure: number | undefined;
  retry: () => void;
  theme: Theme;
  ports: Ports;
}) {
  if (required)
    return (
      <SetupFrame title="Setup required" theme={theme}>
        <p className="text-muted">
          Open the server’s local address to set up a voice connection. If you already set one up,
          check its API key.
        </p>
        <a
          href="/settings/api-keys"
          className="mt-4 inline-block text-sm font-medium text-accent underline"
        >
          API keys
        </a>
      </SetupFrame>
    );
  if (failure !== undefined) return <SetupUnavailable {...{ failure, retry, theme, ports }} />;
  return (
    <SetupFrame title="Set up Open Voice Harness" theme={theme}>
      <p role="status" className="text-muted">
        Checking setup…
      </p>
    </SetupFrame>
  );
}

function SetupUnavailable({
  failure,
  retry,
  theme,
  ports,
}: {
  failure: number;
  retry: () => void;
  theme: Theme;
  ports: Ports;
}) {
  const auth = useAuth(ports);
  const signIn = auth === 'signed-out' || failure === 401;
  const message = signIn
    ? 'Sign in again to continue setup.'
    : failure === 403
      ? 'This address does not allow access to setup. Open the server’s local address and try again.'
      : 'Setup status is unavailable. Check that the server is running, then try again.';
  return (
    <SetupFrame title="Set up Open Voice Harness" theme={theme}>
      <p role="alert" className="mb-4 text-bad">
        {message}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={retry}>Try again</Button>
        {signIn && <SetupSignIn path={ports.env.route.path()} />}
      </div>
    </SetupFrame>
  );
}

export function SetupGate({
  ports,
  workspace,
}: {
  ports: Ports;
  workspace: (setup: WorkspaceProgress, theme: Theme) => ReactNode;
}) {
  const theme = useTheme(ports);
  const { api, env } = ports;
  const { status, setStatus, failure, retry } = useSetupStatus(api);
  useEffect(() => {
    if (status?.preloadVoiceDetector && isWorkingView(env.route.path()))
      return ports.warmVoiceDetector?.();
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
  const voiceAnswered = useCallback(() => update('agents'), [update]);
  const path = useSyncExternalStore(env.route.watch, env.route.path);
  const currentStep = isWorkingView(path) ? progress : undefined;
  const workspaceSetup = {
    step: currentStep === 'microphone' ? undefined : currentStep,
    finish,
    voiceAnswered,
  } satisfies WorkspaceProgress;

  // A missing key must stay repairable while the profile is not ready to talk.
  if (status?.status === 'setup_required' && path === pathOf('api-keys'))
    return (
      <SetupFrame title="API keys" theme={theme}>
        <ApiKeys api={api} />
        <a href="/" className="mt-4 inline-block text-sm font-medium text-accent underline">
          Back to setup
        </a>
      </SetupFrame>
    );
  // An older server may lack the setup route. An unfinished setup still needs a current status.
  if (failure === 404 && !progress) return workspace(workspaceSetup, theme);
  if (status?.status === 'ready') {
    if (currentStep === 'microphone')
      return (
        <SetupFrame title="Test your microphone" step={2} theme={theme}>
          <SetupMicrophone env={env} result={result} next={() => update('call')} skip={finish} />
        </SetupFrame>
      );
    return workspace(workspaceSetup, theme);
  }
  if (status?.providers?.length)
    return (
      <ProviderSteps
        providers={status.providers}
        api={api}
        saved={(saved) => {
          update('microphone');
          if (saved) {
            setResult(saved);
            setStatus({ status: 'ready' });
          }
        }}
        theme={theme}
      />
    );
  return (
    <SetupStatusScreen
      required={status?.status === 'setup_required'}
      failure={failure}
      retry={retry}
      theme={theme}
      ports={ports}
    />
  );
}

export interface WorkspaceProgress {
  step: 'call' | 'agents' | undefined;
  finish: () => void;
  voiceAnswered: () => void;
}
