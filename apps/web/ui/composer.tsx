import { Phone, PhoneOff } from 'lucide-react';
import { callLabel } from '../state/call';
import type { CallState } from '../state/call';
import { IconButton } from './button';
import { cn } from './cn';
import { Logo } from './logo';

/**
 * The one input row: the mark at the left shows listening and interrupts an answer,
 * the field waits for typed input, and a single button starts or ends the call.
 */
export function Composer({
  state,
  inCall,
  interrupt,
  start,
  finish,
  startLabel = 'Resume conversation',
  bare = false,
  busy = false,
}: {
  state: CallState;
  inCall: boolean;
  interrupt: () => void;
  start: () => void;
  finish: () => void;
  startLabel?: string;
  /** Placed inside a page instead of docked at its bottom. */
  bare?: boolean;
  /** A start is under way, or a call runs elsewhere. */
  busy?: boolean;
}) {
  const listening = inCall && state.phase === 'active';
  const label = inCall ? callLabel(state) : '';
  return (
    <div
      className={cn(
        bare ? 'w-full' : 'shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]',
      )}
    >
      {/* Listening is shown by the mark alone; other states are also written out. */}
      <p
        role="status"
        className={cn('pb-1 text-center text-sm text-muted', label === 'Listening' && 'sr-only')}
      >
        {label}
      </p>
      <div className="mx-auto flex w-full max-w-3xl items-center gap-2 rounded-full border border-line bg-raise p-1.5 shadow-sm">
        <button
          type="button"
          aria-label="Interrupt the answer"
          disabled={!listening}
          onClick={interrupt}
          className={cn(
            'flex h-11 w-14 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:cursor-default',
            listening && 'bg-accent/15 ring-2 ring-accent',
          )}
        >
          <Logo tone={listening ? 'listening' : 'idle'} />
        </button>
        <input
          disabled
          aria-label="Message"
          placeholder="Typing is not available yet"
          className="min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-muted"
        />
        {inCall ? (
          <IconButton
            label="End conversation"
            variant="danger"
            disabled={state.phase === 'ending'}
            onClick={finish}
          >
            <PhoneOff className="size-5" />
          </IconButton>
        ) : (
          <IconButton label={startLabel} variant="primary" onClick={start} disabled={busy}>
            <Phone className="size-5" />
          </IconButton>
        )}
      </div>
    </div>
  );
}
