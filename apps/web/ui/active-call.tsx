import { Maximize2, Phone } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CallStatus } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { Button, IconButton } from './button';
import type { Ports } from './hooks';
import { displayTitle } from './title';

export type DisplayedCall = NonNullable<CallStatus['call']>;
interface Reading {
  call: DisplayedCall | null;
  stale: boolean;
  observedAt?: number;
}

export function useActiveCall({ api, env }: Ports, enabled: boolean, eventRevision: string) {
  const [reading, setReading] = useState<Reading>({ call: null, stale: false });
  const [revision, setRevision] = useState(0);
  const [ending, setEnding] = useState(false);
  const [failedEnd, setFailedEnd] = useState<string>();
  useEffect(() => {
    if (!enabled) {
      setReading({ call: null, stale: false });
      return;
    }
    const controller = new AbortController();
    let pending = false;
    const read = async () => {
      if (pending || !env.pageVisible()) return;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const { call } = await api.callStatus(signal);
        if (!controller.signal.aborted) setReading({ call, stale: false, observedAt: Date.now() });
      } catch (error) {
        if (!controller.signal.aborted)
          setReading(({ call, observedAt }) => ({
            call: error instanceof ApiError && [401, 403].includes(error.status) ? null : call,
            stale: true,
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
  }, [api, env, enabled, eventRevision, revision]);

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
      setRevision((value) => value + 1);
    }
  };
  return {
    ...reading,
    call: enabled ? reading.call : null,
    ending,
    failedEnd,
    finish,
  };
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

function CallConversation({
  call,
  viewed,
  open,
}: {
  call: DisplayedCall;
  viewed: string | undefined;
  open: (id: string) => void;
}) {
  const elsewhere = viewed !== undefined && viewed !== call.conversationId;
  const title = displayTitle(call.title, call.titleSource);
  return (
    <button
      type="button"
      className="flex min-h-11 max-w-full cursor-pointer flex-col items-start justify-center text-left text-muted hover:text-ink"
      aria-label={elsewhere ? `Return to call: ${title}` : undefined}
      onClick={() => open(call.conversationId)}
      title={title}
    >
      {elsewhere && <span className="text-xs font-medium">Call in another conversation</span>}
      <span className="line-clamp-2 wrap-anywhere underline underline-offset-2">{title}</span>
    </button>
  );
}

export function ActiveCall({
  env,
  status,
  local,
  viewed,
  open,
  openCallView,
  hangUpLocal,
}: {
  env: BrowserEnv;
  status: ReturnType<typeof useActiveCall>;
  local: boolean;
  viewed: string | undefined;
  open: (id: string) => void;
  openCallView: (() => void) | undefined;
  hangUpLocal: { finish: () => void; ending: boolean } | undefined;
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
          {openCallView && (
            <IconButton label="Open call view" onClick={openCallView}>
              <Maximize2 className="size-4" aria-hidden="true" />
            </IconButton>
          )}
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
