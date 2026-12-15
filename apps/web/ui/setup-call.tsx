import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { endNotice } from '../state/call';
import type { Ports } from './hooks';
import type { Theme } from './setup';
import { useWorkspace, type Workspace } from './workspace';
import { Button } from './button';
import { SetupFrame, SetupSignIn } from './setup-frame';

export function WorkspaceSetup({
  ports,
  firstCall,
  theme,
  finishSetup,
  workspace,
}: {
  ports: Ports;
  firstCall: boolean;
  theme: Theme;
  finishSetup: () => void;
  workspace: (ws: Workspace, hint: ReactNode) => ReactNode;
}) {
  const ws = useWorkspace(ports);
  const active = ws.state.phase === 'active';
  const [enteredCall, setEnteredCall] = useState(false);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (firstCall && active) setEnteredCall(true);
    if (!ws.calling) {
      setEnteredCall(false);
      setAnswered(false);
    }
  }, [active, firstCall, ws.calling]);
  if (firstCall && !active && !(ws.calling && enteredCall))
    return (
      <SetupCall
        ports={ports}
        theme={theme}
        ws={ws}
        skip={finishSetup}
        exchanged={() => {
          setAnswered(true);
          finishSetup();
        }}
      />
    );
  const hint = answered
    ? 'Voice test complete. You can read the reply in this conversation.'
    : 'Ask a short question after the tone. Try “Can you hear me?”';
  return workspace(
    ws,
    ws.calling && (firstCall || answered) && (
      <p role="status" className="shrink-0 px-4 py-2 text-sm text-muted">
        {hint}
      </p>
    ),
  );
}

function useConfiguredProvider(api: Ports['api']): string | undefined {
  const [provider, setProvider] = useState<string>();
  useEffect(() => {
    let current = true;
    void api.liveSettings(false).then(
      ({ selected, adapters }) => {
        if (current)
          setProvider(
            adapters.find(({ descriptor }) => descriptor.id === selected)?.descriptor.label,
          );
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [api]);
  return provider;
}

function SetupCallFeedback({ ws, problem }: { ws: Workspace; problem: string | undefined }) {
  if (ws.calling) return null;
  const { state } = ws;
  if (ws.signInRequired)
    return (
      <div className="mt-4">
        <p role="alert" className="text-sm text-bad">
          Sign in again to start a call.
        </p>
        <SetupSignIn />
      </div>
    );
  if (state.status === 'provider_unavailable')
    return (
      <div className="mt-4">
        <p role="alert" className="text-sm text-bad">
          The voice provider refused the connection.
        </p>
        <a
          href="/settings/api-keys"
          className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline"
        >
          Check API keys
        </a>
      </div>
    );
  if (state.status === 'ended' && !problem)
    return (
      <p role="status" className="mt-4 text-sm text-muted">
        The call ended before a voice answer. Try another call or skip the test.
      </p>
    );
  const error = problem ?? endNotice(state);
  return (
    error && (
      <p role="alert" className="mt-4 text-sm text-bad">
        {error}
      </p>
    )
  );
}

function SetupCall({
  ports,
  theme,
  ws,
  skip,
  exchanged,
}: {
  ports: Ports;
  theme: Theme;
  ws: Workspace;
  skip: () => void;
  exchanged: () => void;
}) {
  const [problem, setProblem] = useState<string>();
  const provider = useConfiguredProvider(ports.api);
  const { call, state } = ws;
  const connecting = state.phase === 'starting' || state.phase === 'reconnecting';
  useEffect(() => {
    if (!connecting) return;
    return ports.env.every(20000, () => {
      setProblem('The connection took too long. Check your network and try again.');
      call.finish();
    });
  }, [connecting, call, ports]);
  return (
    <SetupFrame title="Start your first conversation" step={3} theme={theme}>
      <p className="text-muted">Start a call and ask a short question after the tone.</p>
      <p className="mt-2 text-sm text-muted">
        {provider ?? 'Your configured voice provider'} receives your microphone audio and
        conversation context. Your provider may charge your account for this call.
      </p>
      <SetupCallFeedback ws={ws} problem={problem} />
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <p role="status" className={connecting ? 'text-sm text-muted' : 'sr-only'}>
          {connecting ? 'Connecting…' : ''}
        </p>
        {connecting ? (
          <Button onClick={call.finish}>Cancel</Button>
        ) : (
          <Button
            variant="primary"
            disabled={ws.calling || ws.signInRequired}
            onClick={() => {
              setProblem(undefined);
              ws.start(exchanged);
            }}
          >
            Start conversation
          </Button>
        )}
        {!ws.calling && (
          <Button variant="ghost" onClick={skip}>
            Skip voice test
          </Button>
        )}
      </div>
    </SetupFrame>
  );
}
