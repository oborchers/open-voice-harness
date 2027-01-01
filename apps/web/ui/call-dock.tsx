import { Mic, MicOff, PhoneOff, Play, Square, Volume2, VolumeX } from 'lucide-react';
import type { ComponentProps, ElementType, ReactNode } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { CallElapsed, clockDuration, useElapsedSeconds } from './active-call';
import type { DisplayedCall, useActiveCall } from './active-call';
import { Button } from './button';
import { cn } from './cn';
import type { DockModel } from './dock-state';
import type { Workspace } from './workspace';

type Reading = ReturnType<typeof useActiveCall>;

/** The local path reports the final playback position before it closes the audio link. */
export function finishCall(
  call: DisplayedCall | null,
  status: Reading,
  ws: Workspace,
  local: boolean,
) {
  if (
    !call ||
    (local &&
      (ws.state.status === 'reload_resume' ||
        (call.state !== 'disconnected' &&
          ws.state.phase !== 'reconnecting' &&
          ws.state.status !== 'reconnecting')))
  ) {
    status.endLocal(call?.id, ws.live);
    ws.call.finish();
  } else void status.finish(call.id);
}

type KeyProps = Omit<ComponentProps<'button'>, 'children'> & {
  label: string;
  text: string;
  icon: ElementType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  tone?: 'off' | 'ask' | 'end';
};

/** A large round key with a word under it. The word is hidden where there is no room. */
export function DockKey({ label, text, icon: Icon, tone, className, ...props }: KeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn('call-dock-key', tone && `is-${tone}`, className)}
      {...props}
    >
      <span className="call-dock-disc">
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <span className="call-dock-cap">{text}</span>
    </button>
  );
}

/**
 * The call time in the header, next to the side bar button. While the call connects it reads
 * "Connecting…". The call bar itself carries no status line.
 */
export function CallClock({
  model,
  status,
  env,
}: {
  model: DockModel;
  status: Reading;
  env: BrowserEnv;
}) {
  const { call } = model;
  if (model.ending)
    return (
      <span className="px-2 text-sm text-muted" role="timer">
        Ending…
      </span>
    );
  if (model.phase === 'connecting')
    return (
      <span className="px-2 text-sm text-muted" role="timer">
        Connecting…
      </span>
    );
  if (!call) return null;
  return (
    <span className="px-2 text-sm" role="timer">
      <CallElapsed env={env} reading={status} seconds={call.durationSeconds} />
    </span>
  );
}

/**
 * Only a fact that changes what the person does appears here: a warning or a call that another
 * device holds. A normal call shows nothing, a muted microphone or sound off shows on its key,
 * and a screen reader hears the state.
 */
function DockNote({
  model,
  status,
  env,
  reloading,
}: {
  model: DockModel;
  status: Reading;
  env: BrowserEnv;
  reloading: boolean;
}) {
  const { call, label, note, warn, quiet, local } = model;
  const visible = !quiet && (warn || reloading || !local);
  return (
    <div className={visible ? 'call-dock-status' : 'sr-only'}>
      {visible && (
        <i
          aria-hidden="true"
          className={cn(
            'call-dock-dot',
            warn && 'is-warn',
            model.phase === 'connecting' && 'is-wait',
          )}
        />
      )}
      <span role="status" className="call-dock-label">
        {label}
        {note && <span className="sr-only">, {note}</span>}
      </span>
      {reloading && <ReloadCountdown env={env} status={status} />}
      {visible && call && !local && (
        <span className="text-muted">{call.device ?? 'Elsewhere'}</span>
      )}
    </div>
  );
}

function ReloadCountdown({ env, status }: { env: BrowserEnv; status: Reading }) {
  const remaining = status.call?.reloadRemainingMs;
  const elapsed = useElapsedSeconds(env, remaining === undefined ? undefined : status.observedAt);
  if (remaining === undefined) return null;
  const seconds = Math.max(0, Math.ceil(remaining / 1000) - elapsed);
  return (
    <span
      role="timer"
      aria-label="Time left to resume"
      className="shrink-0 whitespace-nowrap text-muted tabular-nums"
    >
      {clockDuration(seconds)} left
    </span>
  );
}

function CallKeys({ model, ws }: { model: DockModel; ws: Workspace }) {
  const { muted, soundOff, audio } = model;
  const live = model.phase === 'live';
  const resume = audio !== 'ok';
  return (
    <>
      <DockKey
        label={muted ? 'Unmute microphone' : 'Mute microphone'}
        text={muted ? 'Unmute' : 'Mute'}
        icon={muted ? MicOff : Mic}
        aria-pressed={muted}
        {...(muted ? { tone: 'off' as const } : {})}
        disabled={!model.canMute}
        onClick={ws.toggleMute}
      />
      <DockKey
        label={soundOff ? 'Turn sound on' : 'Turn sound off'}
        text={soundOff ? 'Sound off' : 'Sound'}
        icon={soundOff ? VolumeX : Volume2}
        aria-pressed={soundOff}
        {...(soundOff ? { tone: 'off' as const } : {})}
        disabled={!live}
        onClick={ws.toggleSound}
      />
      {resume && (
        <DockKey
          label="Resume audio"
          text="Resume"
          icon={Play}
          tone="ask"
          onClick={ws.call.resumeAudio}
        />
      )}
    </>
  );
}

function Controls({
  model,
  ws,
  end,
  extra,
}: {
  model: DockModel;
  ws: Workspace;
  end: () => void;
  extra: ReactNode;
}) {
  const { ending } = model;
  return (
    <div role="group" aria-label="Call controls" className="call-dock-keys">
      <div className="call-dock-main">
        <CallKeys model={model} ws={ws} />
        {/* Always here, where More used to be. Inactive while nothing plays. */}
        <DockKey
          label="Interrupt"
          text="Interrupt"
          icon={Square}
          disabled={!model.speaking}
          onClick={() => ws.call.stopPlayback()}
        />
        {extra}
      </div>
      <DockKey
        label="End call"
        text={ending ? 'Ending…' : 'End'}
        icon={PhoneOff}
        tone="end"
        disabled={!model.canEnd}
        onClick={end}
      />
    </div>
  );
}

/**
 * The call buttons, under the history. They stay in one place whichever conversation is open
 * and whichever device holds the call.
 */
export function CallDock({
  model,
  status,
  ws,
  env,
  requests,
  extra,
}: {
  model: DockModel;
  status: Reading;
  ws: Workspace;
  env: BrowserEnv;
  /** A further key before End, for a view that needs one. */
  extra?: ReactNode;
  /** Opens the requests that wait in the call's conversation, from a view that does not show them. */
  requests: { label: string; open: () => void } | undefined;
}) {
  const { call, elsewhere, conversationId } = model;
  const failed = call !== null && status.failedEnd === call.id;
  return (
    <section aria-label="Current call" className="call-dock" data-phase={model.phase}>
      <div className="call-dock-inner">
        <div className="call-dock-line">
          <DockNote
            model={model}
            status={status}
            env={env}
            reloading={model.local && ws.state.status === 'reload_resume'}
          />
        </div>
        {elsewhere && conversationId && (
          <p className="call-dock-where">
            <span>Your call is in another conversation</span>
            <Button onClick={() => ws.open(conversationId)}>Go to call</Button>
            {requests && <Button onClick={requests.open}>{requests.label}</Button>}
          </p>
        )}
        <Controls
          model={model}
          ws={ws}
          extra={extra}
          end={() => finishCall(call, status, ws, model.local)}
        />
      </div>
      {failed && (
        <p role="alert" className="call-dock-alert">
          Could not confirm that the call ended. Check the call status and try again.
        </p>
      )}
    </section>
  );
}
