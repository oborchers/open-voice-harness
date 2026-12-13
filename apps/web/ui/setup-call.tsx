import { useEffect, useState } from 'react';
import { endNotice } from '../state/call';
import type { Ports } from './hooks';
import type { Theme } from './setup';
import type { Workspace } from './workspace';
import { Button } from './button';
import { SetupFrame } from './setup-frame';

export function SetupCall({
  ports,
  theme,
  ws,
  skip,
}: {
  ports: Ports;
  theme: Theme;
  ws: Workspace;
  skip: () => void;
}) {
  const [problem, setProblem] = useState<string>();
  const { call, state } = ws;
  const connecting = state.phase === 'starting' || state.phase === 'reconnecting';
  const error =
    problem ??
    (state.phase === 'idle' && state.status && state.status !== 'ended'
      ? (endNotice(state) ??
        'The call did not connect. Check microphone access and your provider key, then try again.')
      : undefined);
  useEffect(() => {
    if (!connecting) return;
    return ports.env.every(20000, () => {
      setProblem('The connection took too long. Check your network and try again.');
      call.finish();
    });
  }, [connecting, call, ports]);
  return (
    <SetupFrame title="Start your first conversation" step={3} theme={theme}>
      <p className="text-muted">Start the call, then speak after the tone.</p>
      {error && (
        <p role="alert" className="mt-4 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <p role="status" className={connecting ? 'text-sm text-muted' : 'sr-only'}>
          {connecting ? 'Connecting…' : ''}
        </p>
        {connecting ? (
          <Button onClick={call.finish}>Cancel</Button>
        ) : (
          <Button
            variant="primary"
            disabled={ws.calling}
            onClick={() => {
              setProblem(undefined);
              ws.start();
            }}
          >
            Start conversation
          </Button>
        )}
        {error && (
          <Button variant="ghost" disabled={ws.calling} onClick={skip}>
            Skip for now
          </Button>
        )}
      </div>
    </SetupFrame>
  );
}
