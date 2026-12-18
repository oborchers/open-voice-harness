import { Phone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CallStatus } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import type { Phase } from '../state/call';
import { Button } from './button';
import type { Ports } from './hooks';

export type DisplayedCall = NonNullable<CallStatus['call']>;
interface Reading {
  call: DisplayedCall | null;
  stale: boolean;
  failed?: boolean;
  observedAt?: number;
}

function useRemoteEnd(
  api: Ports['api'],
  setReading: (update: (previous: Reading) => Reading) => void,
  refresh: () => void,
) {
  const [ending, setEnding] = useState(false);
  const [failedEnd, setFailedEnd] = useState<string>();
  const finish = async (id: string) => {
    setEnding(true);
    setFailedEnd(undefined);
    try {
      await api.endDisplayedCall(id);
      setReading((previous) => (previous.call?.id === id ? { ...previous, call: null } : previous));
    } catch {
      setFailedEnd(id);
    } finally {
      setEnding(false);
      refresh();
    }
  };
  return { ending, failedEnd, finish };
}

export function useActiveCall(
  { api, env }: Ports,
  enabled: boolean,
  eventRevision: string,
  localPhase: Phase,
) {
  const [reading, setReading] = useState<Reading>({ call: null, stale: false });
  const previousPhase = useRef(localPhase);
  const [revision, setRevision] = useState(0);
  const [localEnd, setLocalEnd] = useState<{
    id: string | undefined;
    conversationId: string | undefined;
  }>();
  const refresh = () => setRevision((value) => value + 1);
  const remoteEnd = useRemoteEnd(api, setReading, refresh);
  useEffect(() => {
    const phaseChanged = previousPhase.current !== localPhase;
    previousPhase.current = localPhase;
    if (!enabled) {
      setReading({ call: null, stale: false });
      return;
    }
    const controller = new AbortController();
    // A local transition may have ended this call. Disable its cached remote control
    // until confirmed, without hiding settings on ordinary server status updates.
    if (phaseChanged && (localPhase === 'ending' || localPhase === 'idle'))
      setReading((previous) => ({ ...previous, stale: true, failed: false }));
    let pending = false;
    const read = async () => {
      if (pending || !env.pageVisible()) return;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const { call } = await api.callStatus(signal);
        if (!controller.signal.aborted) {
          setReading({ call, stale: false, observedAt: Date.now() });
          if (localPhase === 'idle') setLocalEnd(undefined);
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setReading(({ call, observedAt }) => ({
            call: error instanceof ApiError && [401, 403].includes(error.status) ? null : call,
            stale: true,
            failed: true,
            ...(observedAt === undefined ? {} : { observedAt }),
          }));
      } finally {
        pending = false;
      }
    };
    void read();
    const refresh = () => void read();
    const unwatch = env.watchPage(refresh);
    // The event stream drives updates; this reconciles status after a lost event connection.
    const stop = env.every(45000, refresh);
    return () => {
      controller.abort();
      unwatch();
      stop();
    };
  }, [api, env, enabled, eventRevision, revision, localPhase]);

  const localEndPending =
    localPhase === 'idle' &&
    localEnd !== undefined &&
    (!reading.call ||
      (localEnd.id
        ? reading.call.id === localEnd.id
        : reading.call.conversationId === localEnd.conversationId));
  return {
    ...reading,
    ...remoteEnd,
    call: enabled && !localEndPending ? reading.call : null,
    localEndFailed: enabled && localEndPending && reading.failed === true,
    endLocal: (id: string | undefined, conversationId: string | undefined) => {
      setLocalEnd({ id, conversationId });
      setReading((previous) => ({ ...previous, failed: false }));
    },
    refresh,
  };
}

/** Local audio has ended; this does not assert that the server has ended the call. */
export function LocalCallEndStatus({ status }: { status: ReturnType<typeof useActiveCall> }) {
  if (!status.localEndFailed) return null;
  return (
    <section aria-label="Local call ended" className="border-t border-line px-4 py-2 text-sm">
      <div className="mx-auto flex max-w-3xl items-center gap-3">
        <p role="status" className="min-w-0 flex-1 text-warn">
          Call ended in this browser. Server status unavailable.
        </p>
        <Button onClick={status.refresh}>Try again</Button>
      </div>
    </section>
  );
}

export const displayedCallLabel: Record<DisplayedCall['state'], string> = {
  connecting: 'Call connecting',
  ready: 'Call in progress',
  idle: 'Call on standby',
  disconnected: 'Call connection lost',
};

export function useElapsedSeconds(env: BrowserEnv, observedAt: number | undefined) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (observedAt === undefined) return;
    return env.every(1000, () => {
      if (env.pageVisible()) setNow(Date.now());
    });
  }, [env, observedAt]);
  return observedAt === undefined ? 0 : Math.max(0, Math.floor((now - observedAt) / 1000));
}

export function clockDuration(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function CallElapsed({
  reading,
  env,
  seconds,
}: {
  reading: Reading;
  env: BrowserEnv;
  seconds: number;
}) {
  const ticking = !reading.stale && reading.call?.state !== 'disconnected';
  const elapsed = useElapsedSeconds(env, ticking ? reading.observedAt : undefined);
  return (
    <span className="text-muted tabular-nums" aria-label="Call duration">
      {clockDuration(seconds + elapsed)}
    </span>
  );
}

/** Names where the call is, only while it is not in the conversation the person reads. */
function CallConversation({
  call,
  viewed,
  open,
}: {
  call: DisplayedCall;
  viewed: string | undefined;
  open: (id: string) => void;
}) {
  if (viewed === call.conversationId) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-muted">
      <span>Your call is in another conversation</span>
      <Button size="sm" onClick={() => open(call.conversationId)}>
        Go to call
      </Button>
    </p>
  );
}

export function ActiveCall({
  env,
  status,
  local,
  viewed,
  open,
  hangUpLocal,
  details,
}: {
  env: BrowserEnv;
  status: ReturnType<typeof useActiveCall>;
  local: boolean;
  viewed: string | undefined;
  open: (id: string) => void;
  hangUpLocal: { finish: () => void; ending: boolean } | undefined;
  /** Call cost of the conversation this call belongs to. */
  details?: ReactNode;
}) {
  const { call, stale, ending, failedEnd, finish } = status;
  if (!call) return null;
  const isEnding = ending || hangUpLocal?.ending;
  return (
    <section
      aria-label="Current call"
      className="workspace-current-call border-b border-line bg-raise px-4 py-2"
    >
      <div className="mx-auto flex max-w-3xl items-center gap-3">
        <Phone className="hidden size-4 shrink-0 text-muted sm:block" aria-hidden="true" />
        <div className="min-w-0 flex-1 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span role="status" className="font-medium">
              {stale ? 'Call status unavailable' : displayedCallLabel[call.state]}
            </span>
            <CallElapsed env={env} reading={status} seconds={call.durationSeconds} />
            <span className="text-muted">
              {local ? 'This browser' : (call.device ?? 'Elsewhere')}
            </span>
          </div>
          <CallConversation call={call} viewed={viewed} open={open} />
        </div>
        <div className="flex items-center gap-1">
          {details}
          <Button
            variant="danger"
            className="hover:bg-danger-hover hover:opacity-100 focus-visible:outline-accent"
            disabled={isEnding || (stale && !hangUpLocal)}
            onClick={hangUpLocal?.finish ?? (() => void finish(call.id))}
          >
            {isEnding ? 'Ending…' : 'End call'}
          </Button>
        </div>
      </div>
      {failedEnd === call.id && (
        <p role="alert" className="mx-auto mt-1 max-w-3xl text-sm text-warn">
          Could not confirm that the call ended. Check the call status and try again.
        </p>
      )}
    </section>
  );
}
