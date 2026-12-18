import { ChevronLeft, Mic, MicOff, PhoneOff, Play, Square, Volume2, VolumeX } from 'lucide-react';
import type { ComponentProps, ElementType, Ref } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { CallElapsed } from './active-call';
import type { useActiveCall } from './active-call';
import { cn } from './cn';
import type { DockModel } from './dock-state';
import type { Workspace } from './workspace';

type Reading = ReturnType<typeof useActiveCall>;

type KeyProps = Omit<ComponentProps<'button'>, 'children'> & {
  label: string;
  text: string;
  icon: ElementType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  tone?: 'off' | 'ask' | 'end';
};

const tones = {
  off: 'bg-ink text-bg',
  ask: 'bg-warn text-bg',
  end: 'bg-danger text-on-danger hover:bg-danger-hover',
} as const;

/** A large key with a word under the icon. It keeps its place and becomes inactive. */
function FullKey({ label, text, icon: Icon, tone, className, ...props }: KeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        'flex min-h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-[1.75rem] bg-soft text-lg font-semibold text-ink transition-colors hover:bg-line disabled:cursor-default disabled:opacity-40 disabled:hover:bg-soft [@media(orientation:landscape)_and_(max-height:32rem)]:min-h-0',
        tone && tones[tone],
        className,
      )}
      {...props}
    >
      <Icon className="size-11" aria-hidden="true" />
      <span>{text}</span>
    </button>
  );
}

function FullClock({ model, status, env }: { model: DockModel; status: Reading; env: BrowserEnv }) {
  const { call } = model;
  if (model.ending) return <span className="text-muted">Ending…</span>;
  if (model.phase === 'connecting') return <span className="text-muted">Connecting…</span>;
  if (!call) return null;
  return <CallElapsed env={env} reading={status} seconds={call.durationSeconds} />;
}

/**
 * The same four keys as the call bar, in the same order, much larger and in reach of the thumb.
 * Resume audio is the only extra key and sits above the four.
 */
function FullKeys({ model, ws, end }: { model: DockModel; ws: Workspace; end: () => void }) {
  const { muted, soundOff } = model;
  const live = model.phase === 'live';
  return (
    <div role="group" aria-label="Call controls" className="flex flex-col gap-3">
      {model.audio !== 'ok' && (
        <FullKey
          label="Resume audio"
          text="Resume"
          icon={Play}
          tone="ask"
          className="min-h-20"
          onClick={ws.call.resumeAudio}
        />
      )}
      <div className="grid grid-cols-2 gap-3 [@media(orientation:landscape)_and_(max-height:32rem)]:grid-rows-2 [@media(orientation:landscape)_and_(max-height:32rem)]:flex-1">
        <FullKey
          label={muted ? 'Unmute microphone' : 'Mute microphone'}
          text={muted ? 'Unmute' : 'Mute'}
          icon={muted ? MicOff : Mic}
          aria-pressed={muted}
          {...(muted ? { tone: 'off' as const } : {})}
          disabled={!live}
          onClick={ws.toggleMute}
        />
        <FullKey
          label={soundOff ? 'Turn sound on' : 'Turn sound off'}
          text={soundOff ? 'Sound off' : 'Sound'}
          icon={soundOff ? VolumeX : Volume2}
          aria-pressed={soundOff}
          {...(soundOff ? { tone: 'off' as const } : {})}
          disabled={!live}
          onClick={ws.toggleSound}
        />
        <FullKey
          label="Interrupt"
          text="Interrupt"
          icon={Square}
          disabled={!model.speaking}
          onClick={() => ws.call.stopPlayback()}
        />
        <FullKey
          label="End call"
          text={model.ending ? 'Ending…' : 'End'}
          icon={PhoneOff}
          tone="end"
          disabled={!model.canEnd}
          onClick={end}
        />
      </div>
    </div>
  );
}

/**
 * The call on a full page, for use in a car: big status and time, four large keys at the
 * bottom and a way back to the history that does not hang up. It shares the call with the
 * dock, so switching causes no new connection.
 */
export function CallFullscreen({
  model,
  status,
  ws,
  env,
  end,
  back,
  backRef,
}: {
  model: DockModel;
  status: Reading;
  ws: Workspace;
  env: BrowserEnv;
  end: () => void;
  back: () => void;
  backRef: Ref<HTMLButtonElement>;
}) {
  return (
    <section
      aria-label="Full screen call"
      data-phase={model.phase}
      className="fixed inset-x-0 top-[var(--visible-top,0px)] z-30 flex h-[var(--visible-height,100dvh)] flex-col gap-4 overflow-hidden bg-bg px-[max(1rem,calc((100vw-42rem)/2))] pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink [@media(orientation:landscape)_and_(max-height:32rem)]:px-5 [@media(orientation:landscape)_and_(max-height:32rem)]:grid [@media(orientation:landscape)_and_(max-height:32rem)]:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] [@media(orientation:landscape)_and_(max-height:32rem)]:grid-rows-[1fr_auto]"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-1 pt-2 [@media(orientation:landscape)_and_(max-height:32rem)]:row-span-2 [@media(orientation:landscape)_and_(max-height:32rem)]:justify-center">
        <p
          role="status"
          className={cn(
            'flex items-center gap-3 text-[2rem] leading-tight font-semibold',
            model.warn && 'text-warn',
          )}
        >
          <i
            aria-hidden="true"
            className={cn('size-3.5 shrink-0 rounded-full bg-accent', model.warn && 'bg-warn')}
          />
          {model.label}
        </p>
        {model.note && <p className="text-lg text-muted">{model.note}</p>}
        <p role="timer" className="text-2xl text-muted tabular-nums">
          <FullClock model={model} status={status} env={env} />
        </p>
      </div>
      <FullKeys model={model} ws={ws} end={end} />
      <button
        ref={backRef}
        type="button"
        onClick={back}
        className="flex min-h-14 cursor-pointer items-center justify-center gap-2 rounded-full border border-line text-base font-medium hover:bg-soft [@media(orientation:landscape)_and_(max-height:32rem)]:col-start-2 [@media(orientation:landscape)_and_(max-height:32rem)]:min-h-12"
      >
        <ChevronLeft className="size-5" aria-hidden="true" />
        Back to conversation
      </button>
    </section>
  );
}
